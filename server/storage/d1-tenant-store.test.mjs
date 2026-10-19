import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createD1TenantDirectory, MAX_BILLING_EVENTS, MAX_TENANTS } from "./d1-tenant-store.mjs";

const STORAGE_KEY = "7f".repeat(32);
const WALLET_A = `0x${"ab".repeat(20)}`;
const WALLET_B = `0x${"cd".repeat(20)}`;
const SUBJECT_A = "unity-subject-a";
const SUBJECT_B = "unity-subject-b";
const ACCOUNT_A = `acct_${"1".repeat(32)}`;
const ACCOUNT_B = `acct_${"2".repeat(32)}`;
const ORGANIZATION_A = `org_${"3".repeat(32)}`;
const ORGANIZATION_B = `org_${"4".repeat(32)}`;
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const ISO = new Date(NOW).toISOString();
const NEXT_MONTH = Date.UTC(2026, 1, 15, 12, 0, 0);

function normalize(sql) {
  return String(sql).replace(/\s+/g, " ").trim();
}

// The pieces of the D1 schema this adapter actually depends on. Nothing here is
// tied to an exact SQL string: the fake parses a statement into a table plus a
// column list and applies the constraints the schema declares.
const SCHEMA = Object.freeze({
  accounts: { pk: ["id"], unique: [["unetwork_subject"]] },
  organizations: { pk: ["id"], unique: [["account_id"]] },
  organization_members: { pk: ["organization_id", "subject_id", "wallet_address"], unique: [] },
  subscriptions: { pk: ["account_id"], unique: [] },
  usage_counters: { pk: ["account_id", "period", "feature"], unique: [] },
  billing_events: { pk: ["event_id"], unique: [] },
});

function rowKey(table, row) {
  return SCHEMA[table].pk.map(column => String(row[column])).join("\u0000");
}

function constraintMessage(table, columns) {
  return `UNIQUE constraint failed: ${columns.map(column => `${table}.${column}`).join(", ")}`;
}

function checkRow(table, row) {
  if ((table === "accounts" || table === "organization_members")
    && typeof row.wallet_address === "string"
    && row.wallet_address !== row.wallet_address.toLowerCase()) {
    throw new Error(`CHECK constraint failed: ${table}.wallet_address_lowercase`);
  }
  if (table === "organization_members" && !["owner", "admin"].includes(row.role)) {
    throw new Error("CHECK constraint failed: organization_members.role_allowed");
  }
  if (table === "usage_counters" && !(Number.isSafeInteger(row.usage_count) && row.usage_count >= 0)) {
    throw new Error("CHECK constraint failed: usage_counters.usage_count_nonnegative");
  }
}

function assertInsertAllowed(table, candidate, rows) {
  const key = rowKey(table, candidate);
  if (rows.has(key)) throw new Error(constraintMessage(table, SCHEMA[table].pk));
  for (const group of SCHEMA[table].unique) {
    for (const row of rows.values()) {
      if (group.every(column => row[column] === candidate[column])) throw new Error(constraintMessage(table, group));
    }
  }
}

function splitConditions(fragment) {
  return fragment.split(" AND ").map(condition => condition.split("=")[0].trim());
}

function parseSelect(sql) {
  const match = /^SELECT (.+) FROM (\w+)(.*)$/s.exec(sql);
  if (!match) throw new Error(`UNEXPECTED_SELECT: ${sql}`);
  const table = match[2];
  if (!SCHEMA[table]) throw new Error(`UNKNOWN_TABLE: ${table}`);
  const tail = match[3];
  const orderMatch = / ORDER BY (.+?)(?= LIMIT |$)/i.exec(tail);
  const order = orderMatch ? orderMatch[1].split(",").map(column => column.trim()) : [];
  const limitMatch = / LIMIT (\d+)/i.exec(tail);
  const limit = limitMatch ? Number(limitMatch[1]) : null;
  return { table, order, limit };
}

class FakeStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new FakeStatement(this.db, this.sql, params);
  }

  async all() {
    if (this.db.failReads > 0) {
      this.db.failReads -= 1;
      throw new Error("D1_READ_ERROR");
    }
    this.db.statements.push(this.sql);
    return this.db.select(this.sql, this.params);
  }

  async first() {
    const result = await this.all();
    return result.results[0] ?? null;
  }

  async run() {
    this.db.statements.push(this.sql);
    return this.db.execute(this.sql, this.params);
  }
}

class FakeD1 {
  constructor() {
    this.tables = Object.fromEntries(Object.keys(SCHEMA).map(table => [table, new Map()]));
    this.statements = [];
    this.failWrites = 0;
    this.failReads = 0;
    this.failAfter = null;
    this.failBatchCall = null;
    this.holdBatch = null;
    this.batchCalls = 0;
    this.cancelAtPeriodEndSupported = true;
  }

  prepare(sql) {
    return new FakeStatement(this, normalize(sql));
  }

  select(sql, params = []) {
    void params;
    this.assertSubscriptionCancelColumn(sql);
    const { table, order, limit } = parseSelect(sql);
    let rows = [...this.tables[table].values()].map(row => ({ ...row }));
    if (order.length) {
      rows.sort((left, right) => {
        for (const column of order) {
          const a = left[column];
          const b = right[column];
          if (a === b) continue;
          return a < b ? -1 : 1;
        }
        return 0;
      });
    }
    if (limit !== null) rows = rows.slice(0, limit);
    if (table === "subscriptions" && /\b0 AS cancel_at_period_end\b/i.test(sql)) {
      rows = rows.map(row => ({ ...row, cancel_at_period_end: 0 }));
    }
    return { results: rows };
  }

  execute(sql, params) {
    this.assertSubscriptionCancelColumn(sql);
    const insert = /^INSERT INTO (\w+) \(([^)]*)\) VALUES \(([^)]*)\)(.*)$/s.exec(sql);
    if (insert) {
      const table = insert[1];
      const columns = insert[2].split(",").map(column => column.trim());
      const candidate = {};
      columns.forEach((column, index) => { candidate[column] = params[index]; });
      const rows = this.tables[table];
      if (/ON CONFLICT/i.test(insert[4])) {
        const existing = rows.get(rowKey(table, candidate));
        const merged = existing ? { ...existing, ...candidate } : candidate;
        checkRow(table, merged);
        rows.set(rowKey(table, merged), merged);
        return { success: true };
      }
      checkRow(table, candidate);
      assertInsertAllowed(table, candidate, rows);
      rows.set(rowKey(table, candidate), candidate);
      return { success: true };
    }

    const update = /^UPDATE (\w+) SET (.+?) WHERE (.+)$/s.exec(sql);
    if (update) {
      const table = update[1];
      const setColumns = update[2].split(",").map(column => column.split("=")[0].trim());
      const conditionColumns = splitConditions(update[3]);
      const setValues = setColumns.map((_, index) => params[index]);
      const conditionValues = conditionColumns.map((_, index) => params[setColumns.length + index]);
      const rows = this.tables[table];
      for (const [key, row] of [...rows]) {
        if (!conditionColumns.every((column, index) => row[column] === conditionValues[index])) continue;
        const updated = { ...row };
        setColumns.forEach((column, index) => { updated[column] = setValues[index]; });
        checkRow(table, updated);
        rows.set(key, updated);
      }
      return { success: true };
    }

    const remove = /^DELETE FROM (\w+) WHERE (.+)$/s.exec(sql);
    if (remove) {
      const table = remove[1];
      const conditionColumns = splitConditions(remove[2]);
      const rows = this.tables[table];
      for (const [key, row] of [...rows]) {
        if (conditionColumns.every((column, index) => row[column] === params[index])) rows.delete(key);
      }
      return { success: true };
    }

    throw new Error(`UNEXPECTED_WRITE: ${sql}`);
  }

  assertSubscriptionCancelColumn(sql) {
    if (this.cancelAtPeriodEndSupported) return;
    const select = /^SELECT (.+) FROM subscriptions\b/i.exec(sql);
    if (select && select[1].split(",").some(column => /^\s*cancel_at_period_end\s*$/i.test(column))) {
      throw new Error("no such column: cancel_at_period_end");
    }
    const insert = /^INSERT INTO subscriptions \(([^)]*)\)/i.exec(sql);
    if (insert && insert[1].split(",").some(column => column.trim().toLowerCase() === "cancel_at_period_end")) {
      throw new Error("no such column: cancel_at_period_end");
    }
    const update = /^UPDATE subscriptions SET (.+?) WHERE /i.exec(sql);
    if (update && update[1].split(",").some(column => column.split("=")[0].trim().toLowerCase() === "cancel_at_period_end")) {
      throw new Error("no such column: cancel_at_period_end");
    }
  }

  async batch(statements) {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error("D1_ERROR");
    }
    // Suspend the call until the test releases it, so a concurrent mutation can
    // be driven while a write is genuinely in flight.
    if (this.holdBatch) {
      const hold = this.holdBatch;
      this.holdBatch = null;
      await hold();
    }
    this.batchCalls += 1;
    // Fail a whole call before it applies anything, so a delta that already
    // landed an earlier group can be retried from the group that did not land.
    if (this.failBatchCall !== null && this.batchCalls >= this.failBatchCall) {
      this.failBatchCall = null;
      throw new Error("D1_GROUP_FAILURE");
    }
    for (const [index, statement] of statements.entries()) {
      await statement.run();
      if (this.failAfter !== null && index + 1 >= this.failAfter) {
        this.failAfter = null;
        // A chunked batch can apply a prefix and then fail, which is the case a
        // retry has to reconcile rather than assume the whole batch rolled back.
        throw new Error("D1_PARTIAL_FAILURE");
      }
    }
  }
}

/** Seed a row straight into a table, bypassing the write path on purpose. */
function putRow(db, table, row) {
  db.tables[table].set(rowKey(table, row), row);
}

function accountRow({
  id = ACCOUNT_A,
  subjectId = SUBJECT_A,
  walletAddress = WALLET_A,
  status = "active",
  planId = "pilot",
  createdAt = ISO,
  updatedAt = ISO,
} = {}) {
  return { id, unetwork_subject: subjectId, wallet_address: walletAddress, status, plan_id: planId, created_at: createdAt, updated_at: updatedAt };
}

function organizationRow({ id = ORGANIZATION_A, accountId = ACCOUNT_A, walletAddress = WALLET_A, createdAt = ISO } = {}) {
  return { id, account_id: accountId, name: walletAddress, created_at: createdAt };
}

function memberRow({ organizationId = ORGANIZATION_A, accountId = ACCOUNT_A, subjectId = SUBJECT_A, walletAddress = WALLET_A, role = "owner" } = {}) {
  return { organization_id: organizationId, account_id: accountId, subject_id: subjectId, wallet_address: walletAddress, role };
}

function seedTenant(db, { account = {}, organization = {}, member = {} } = {}) {
  putRow(db, "accounts", accountRow(account));
  putRow(db, "organizations", organizationRow(organization));
  putRow(db, "organization_members", memberRow(member));
}

function storeOn(db, options = {}) {
  return createD1TenantDirectory({ db, storageKey: STORAGE_KEY, now: () => NOW, ...options });
}

function sessionFor(tenant, overrides = {}) {
  return {
    tenantId: tenant.accountId,
    organizationId: tenant.organizationId,
    subjectId: tenant.owner.subjectId,
    walletAddress: tenant.owner.walletAddress,
    ...overrides,
  };
}

test("provisioning writes exactly one account, organization, member and subscription row set", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();

  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await store.flush();

  assert.equal(db.tables.accounts.size, 1);
  assert.equal(db.tables.organizations.size, 1);
  assert.equal(db.tables.organization_members.size, 1);
  assert.equal(db.tables.subscriptions.size, 1);

  const account = [...db.tables.accounts.values()][0];
  assert.equal(account.id, tenant.accountId);
  assert.equal(account.unetwork_subject, SUBJECT_A);
  assert.equal(account.wallet_address, WALLET_A);
  assert.equal(account.status, "active");
  assert.equal(account.plan_id, "free");

  const organization = [...db.tables.organizations.values()][0];
  assert.equal(organization.id, tenant.organizationId);
  assert.equal(organization.account_id, tenant.accountId);

  const member = [...db.tables.organization_members.values()][0];
  assert.equal(member.organization_id, tenant.organizationId);
  assert.equal(member.account_id, tenant.accountId);
  assert.equal(member.subject_id, SUBJECT_A);
  assert.equal(member.wallet_address, WALLET_A);
  assert.equal(member.role, "owner");

  const subscription = [...db.tables.subscriptions.values()][0];
  assert.equal(subscription.account_id, tenant.accountId);
  assert.equal(subscription.plan_id, "free");
  assert.equal(subscription.status, "not_configured");
  assert.equal(subscription.provider, null);
  assert.equal(subscription.provider_customer_id, null);
});

test("an existing D1 pilot with no subscription remains authorized after the default changes", async () => {
  const db = new FakeD1();
  seedTenant(db, { account: { planId: "pilot" } });
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.getTenant(ACCOUNT_A);

  assert.equal(tenant.plan, "pilot");
  assert.equal(tenant.subscription.status, "not_configured");
  assert.doesNotThrow(() => store.authorize(sessionFor(tenant), "account.read"));
  assert.equal(store.publicSession(sessionFor(tenant)).entitlements.planId, "pilot");
});

test("an identity is reused while a different subject gets its own account", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();

  const first = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await store.flush();
  assert.equal(db.tables.accounts.size, 1);

  // The same subject+wallet is the same tenant and must not add a row.
  const reused = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await store.flush();
  assert.deepEqual(reused, first);
  assert.equal(db.tables.accounts.size, 1);
  assert.equal(db.tables.organizations.size, 1);
  assert.equal(db.tables.organization_members.size, 1);

  const second = store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  await store.flush();
  assert.notEqual(second.accountId, first.accountId);
  assert.equal(db.tables.accounts.size, 2);
  assert.equal(db.tables.organizations.size, 2);
  assert.equal(db.tables.organization_members.size, 2);
});

test("a second wallet under the same subject is a conflict before any write", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await store.flush();

  assert.throws(
    () => store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_B }),
    /TENANT_SUBJECT_WALLET_CONFLICT/,
  );
  assert.equal(db.tables.accounts.size, 1);
});

test("losing a provisioning race fails the request and the next hydrate converges on the winner", async () => {
  const db = new FakeD1();
  const isolateA = storeOn(db);
  await isolateA.hydrate();
  // Isolate B hydrates while the database is still empty.
  const isolateB = storeOn(db);
  await isolateB.hydrate();

  const winner = isolateA.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await isolateA.flush();
  assert.equal(db.tables.accounts.size, 1);

  isolateB.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await assert.rejects(isolateB.flush(), /TENANT_DIRECTORY_BINDING_CONFLICT/);
  assert.equal(db.tables.accounts.size, 1, "the rejected writer must not have added an account");

  await isolateB.hydrate();
  assert.equal(isolateB.size(), 1);
  assert.equal(db.tables.accounts.size, 1);

  const converged = isolateB.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  assert.equal(converged.accountId, winner.accountId);
  assert.equal(db.tables.accounts.size, 1);
  assert.equal(db.tables.organizations.size, 1);
  assert.equal(db.tables.organization_members.size, 1);
});

test("a fresh isolate reads back plan, subscription, members and usage", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();

  const tenant = writer.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  writer.applySubscriptionEvent({
    eventId: "evt_roundtrip",
    accountId: tenant.accountId,
    provider: "stripe",
    status: "active",
    planId: "operator",
    customerId: "cus_roundtrip",
    subscriptionId: "sub_roundtrip",
    currentPeriodEnd: "2026-12-01T00:00:00.000Z",
  });
  writer.consume(sessionFor(tenant), "monthlyMessageAssist", 3);
  await writer.flush();

  const reader = storeOn(db);
  await reader.hydrate();
  const loaded = reader.getTenant(tenant.accountId);

  assert.equal(loaded.accountId, tenant.accountId);
  assert.equal(loaded.organizationId, tenant.organizationId);
  assert.equal(loaded.plan, "operator");
  assert.equal(loaded.status, "active");
  assert.deepEqual(loaded.subscription, {
    provider: "stripe",
    status: "active",
    customerId: "cus_roundtrip",
    subscriptionId: "sub_roundtrip",
    currentPeriodEnd: "2026-12-01T00:00:00.000Z",
    cancelAtPeriodEnd: false,
    updatedAt: ISO,
  });
  assert.deepEqual(loaded.owner, { subjectId: SUBJECT_A, walletAddress: WALLET_A });
  assert.deepEqual(loaded.members, [{ subjectId: SUBJECT_A, walletAddress: WALLET_A, role: "owner" }]);
  assert.equal(loaded.usage.period, "2026-01");
  assert.equal(loaded.usage.monthlyMessageAssist, 3);
  assert.equal(reader.billingEvents.size, 1);
});

test("consume increments the counter and a rolled-over period starts a new row", async () => {
  const db = new FakeD1();
  let clock = NOW;
  const store = createD1TenantDirectory({ db, storageKey: STORAGE_KEY, now: () => clock });
  await store.hydrate();

  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const session = sessionFor(tenant);
  assert.deepEqual(
    store.consume(session, "monthlyMessageAssist", 2),
    { period: "2026-01", metric: "monthlyMessageAssist", quantity: 2, total: 2 },
  );
  await store.flush();
  assert.equal(db.tables.usage_counters.size, 1);

  clock = NEXT_MONTH;
  assert.deepEqual(
    store.consume(session, "monthlyMessageAssist", 1),
    { period: "2026-02", metric: "monthlyMessageAssist", quantity: 1, total: 1 },
  );
  await store.flush();

  const rows = [...db.tables.usage_counters.values()];
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.period === "2026-01").usage_count, 2, "the earlier period stays intact");
  assert.equal(rows.find(row => row.period === "2026-02").usage_count, 1);
  assert.equal(store.getTenant(tenant.accountId).usage.period, "2026-02");
  assert.equal(store.getTenant(tenant.accountId).usage.monthlyMessageAssist, 1);
});

test("a subscription event applies once, replays as duplicate, and rejects a changed payload", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenantA = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });

  const event = {
    eventId: "evt_subscription",
    accountId: tenantA.accountId,
    provider: "stripe",
    status: "active",
    planId: "operator",
    customerId: "cus_shared",
  };
  assert.equal(store.applySubscriptionEvent(event).state, "applied");
  assert.equal(store.applySubscriptionEvent(event).state, "duplicate");
  await store.flush();
  const stateDigest = createHash("sha256").update(JSON.stringify([
    tenantA.accountId, "stripe", "active", "operator", "cus_shared", null, null, false,
  ])).digest("hex");
  assert.equal(store.findBillingEvent("evt_subscription").digest, stateDigest);

  // The replay guard survives an isolate recycle because it is a stored row.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.billingEvents.size, 1);
  assert.equal(reader.applySubscriptionEvent(event).state, "duplicate");

  assert.throws(
    () => store.applySubscriptionEvent({ ...event, status: "canceled" }),
    /BILLING_EVENT_CONFLICT/,
  );

  // A different event claiming a customer id another tenant already owns cannot
  // silently move the subscription.
  const tenantB = store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  assert.throws(
    () => store.applySubscriptionEvent({ eventId: "evt_foreign_customer", accountId: tenantB.accountId, status: "active", planId: "operator", customerId: "cus_shared" }),
    /BILLING_CUSTOMER_MISMATCH/,
  );
});

test("D1 keeps a cancel-at-period-end Starter active, then falls back to Free with linkage intact", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const session = sessionFor(tenant);

  store.applySubscriptionEvent({
    eventId: "evt_d1_cancel_scheduled",
    accountId: tenant.accountId,
    planId: "operator",
    status: "active",
    customerId: "cus_d1_transition",
    subscriptionId: "sub_d1_transition",
    cancelAtPeriodEnd: true,
  });
  assert.equal(store.getTenant(tenant.accountId).plan, "operator");
  assert.equal(store.publicSession(session).entitlements.planId, "starter");
  assert.doesNotThrow(() => store.authorize(session, "account.read"));

  store.applySubscriptionEvent({
    eventId: "evt_d1_canonical_starter",
    accountId: tenant.accountId,
    planId: "starter",
    status: "active",
    customerId: "cus_d1_transition",
    subscriptionId: "sub_d1_transition",
    cancelAtPeriodEnd: true,
  });
  assert.equal(store.getTenant(tenant.accountId).plan, "operator", "canonical Starter reconciliation preserves the stored legacy ID");

  store.applySubscriptionEvent({
    eventId: "evt_d1_cancel_effective",
    accountId: tenant.accountId,
    planId: "starter",
    status: "canceled",
    customerId: "cus_d1_transition",
    subscriptionId: "sub_d1_transition",
    cancelAtPeriodEnd: false,
  });
  assert.equal(store.getTenant(tenant.accountId).plan, "free");
  assert.equal(store.getTenant(tenant.accountId).subscription.customerId, "cus_d1_transition");
  assert.equal(store.getTenant(tenant.accountId).subscription.subscriptionId, "sub_d1_transition");
  assert.equal(store.publicSession(session).entitlements.limits.monthlyAiRuns, 10);
  assert.doesNotThrow(() => store.authorize(session, "account.read"));

  store.applySubscriptionEvent({
    eventId: "evt_d1_past_due",
    accountId: tenant.accountId,
    planId: "starter",
    status: "past_due",
    customerId: "cus_d1_transition",
    subscriptionId: "sub_d1_transition",
  });
  assert.equal(store.getTenant(tenant.accountId).plan, "free");
  await store.flush();
  const reader = storeOn(db);
  await reader.hydrate();
  const restored = reader.getTenant(tenant.accountId);
  assert.equal(restored.plan, "free");
  assert.equal(restored.subscription.status, "past_due");
  assert.equal(restored.subscription.customerId, "cus_d1_transition");
  assert.equal(restored.subscription.subscriptionId, "sub_d1_transition");
});

test("a signed payload digest persists through D1 and origin/main event digests still replay", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const legacyEvent = {
    eventId: "evt_origin_main",
    accountId: tenant.accountId,
    provider: "stripe",
    status: "active",
    planId: "operator",
    customerId: "cus_legacy",
    subscriptionId: "sub_legacy",
    currentPeriodEnd: "2027-01-15T00:00:00.000Z",
  };
  const oldDigest = createHash("sha256").update(JSON.stringify([
    legacyEvent.accountId, legacyEvent.provider, legacyEvent.status, legacyEvent.planId,
    legacyEvent.customerId, legacyEvent.subscriptionId, legacyEvent.currentPeriodEnd,
  ])).digest("hex");
  const signedPayloadHash = "a".repeat(64);
  assert.equal(store.applySubscriptionEvent({
    ...legacyEvent,
    eventId: "evt_signed_payload",
    signedPayloadHash,
  }).state, "applied");
  await store.flush();
  putRow(db, "billing_events", {
    event_id: legacyEvent.eventId,
    account_id: legacyEvent.accountId,
    event_type: "subscription.updated",
    payload_hash: oldDigest,
    processed_at: ISO,
  });

  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.findBillingEvent("evt_signed_payload").digest, signedPayloadHash);
  assert.equal(reader.applySubscriptionEvent({
    ...legacyEvent,
    eventType: "subscription.updated",
  }).state, "duplicate");
});

test("an adapter that detected the old schema recovers after migration 0042 is applied", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  const tenant = writer.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await writer.flush();

  db.cancelAtPeriodEndSupported = false;
  const subscriptionRow = [...db.tables.subscriptions.values()][0];
  delete subscriptionRow.cancel_at_period_end;
  const adapter = storeOn(db);
  await adapter.hydrate();
  assert.equal(adapter.getTenant(tenant.accountId).subscription.cancelAtPeriodEnd, false);
  adapter.applySubscriptionEvent({
    eventId: "evt_scheduled_cancel",
    accountId: tenant.accountId,
    provider: "stripe",
    status: "active",
    planId: "operator",
    customerId: "cus_scheduled_cancel",
    cancelAtPeriodEnd: true,
  });
  await assert.rejects(adapter.flush(), /TENANT_DIRECTORY_STORAGE_UNAVAILABLE/);

  // Migration 0042 adds the column with a false default; the same adapter must
  // re-probe instead of retaining its old-schema decision for its lifetime.
  db.cancelAtPeriodEndSupported = true;
  for (const row of db.tables.subscriptions.values()) row.cancel_at_period_end = 0;
  await adapter.flush();
  assert.equal([...db.tables.subscriptions.values()][0].cancel_at_period_end, 1);
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.getTenant(tenant.accountId).subscription.cancelAtPeriodEnd, true);
});

test("a session bound to one tenant does not resolve as another", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenantA = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const tenantB = store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  await store.flush();

  const crossTenant = {
    tenantId: tenantB.accountId,
    organizationId: tenantB.organizationId,
    subjectId: tenantA.owner.subjectId,
    walletAddress: tenantA.owner.walletAddress,
  };
  assert.throws(() => store.resolveSession(crossTenant), /TENANT_SESSION_BINDING_MISMATCH/);
});

test("ensureSession reports whether it resolved or provisioned", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();

  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  await store.flush();

  const resolved = store.ensureSession(sessionFor(tenant));
  assert.equal(resolved.changed, false);
  assert.equal(resolved.tenantId, tenant.accountId);
  assert.equal(resolved.organizationId, tenant.organizationId);
  assert.deepEqual(resolved.tenant, tenant);

  const provisioned = store.ensureSession({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  assert.equal(provisioned.changed, true);
  await store.flush();
  assert.equal(db.tables.accounts.size, 2);
});

test("runMetered keeps one request per account and only consumes on success", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const session = sessionFor(tenant);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = store.runMetered(session, 2, async () => {
    await gate;
    return { value: "ok", consumed: 2 };
  });

  await assert.rejects(
    store.runMetered(session, 2, async () => ({ value: "second", consumed: 2 })),
    /MESSAGE_ASSIST_IN_PROGRESS/,
  );

  release();
  assert.equal(await first, "ok");
  assert.equal(store.getTenant(tenant.accountId).usage.monthlyMessageAssist, 2);

  // Work that throws never consumes, and the in-flight slot is released.
  await assert.rejects(
    store.runMetered(session, 2, async () => { throw new Error("WORK_FAILED"); }),
    /WORK_FAILED/,
  );
  assert.equal(store.getTenant(tenant.accountId).usage.monthlyMessageAssist, 2);
});

test("hydrate reads the database once per isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  await store.hydrate();
  const selects = () => db.statements.filter(sql => sql.startsWith("SELECT")).length;
  assert.equal(selects(), 6);

  await store.hydrate();
  assert.equal(selects(), 6);
});

test("an entirely unreadable account table fails the hydrate", async () => {
  const db = new FakeD1();
  putRow(db, "accounts", accountRow({ id: ACCOUNT_A, subjectId: SUBJECT_A, walletAddress: WALLET_A, status: "not-a-status" }));
  putRow(db, "accounts", accountRow({ id: ACCOUNT_B, subjectId: SUBJECT_B, walletAddress: WALLET_B, status: "also-wrong" }));

  await assert.rejects(storeOn(db).hydrate(), /TENANT_DIRECTORY_STORAGE_INVALID/);
});

test("a single unreadable row group is scoped and logged without identity data", async (t) => {
  const db = new FakeD1();
  seedTenant(db, {
    account: { id: ACCOUNT_A, subjectId: SUBJECT_A, walletAddress: WALLET_A },
    organization: { id: ORGANIZATION_A, accountId: ACCOUNT_A, walletAddress: WALLET_A },
    member: { organizationId: ORGANIZATION_A, accountId: ACCOUNT_A, subjectId: SUBJECT_A, walletAddress: WALLET_A },
  });
  // A corrupt account row group of its own: readable columns, wrong status.
  putRow(db, "accounts", accountRow({ id: ACCOUNT_B, subjectId: SUBJECT_B, walletAddress: WALLET_B, status: "bogus" }));

  const spy = t.mock.method(console, "error", () => {});
  const store = storeOn(db);
  await store.hydrate();

  assert.equal(store.size(), 1);
  assert.deepEqual([...store.tenants.keys()], [ACCOUNT_A]);

  assert.equal(spy.mock.calls.length, 1);
  const parsed = JSON.parse(spy.mock.calls[0].arguments[0]);
  assert.equal(parsed.event, "tenant_storage_rows_unreadable");
  const serialized = JSON.stringify(parsed);
  for (const secret of [SUBJECT_A, SUBJECT_B, WALLET_A, WALLET_B]) {
    assert.equal(serialized.includes(secret), false, `the log must not carry ${secret}`);
  }
  // Only counts are logged.
  assert.deepEqual(Object.keys(parsed).sort(), ["billingEvents", "event", "members", "organizations", "subscriptions", "tenants", "usage"]);
});

test("a transient write failure is not durable and a later flush retries it", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });

  db.failWrites = 1;
  await assert.rejects(store.flush(), /TENANT_DIRECTORY_STORAGE_UNAVAILABLE/);
  assert.equal(db.tables.accounts.size, 0);

  // No new mutation is needed: the delta stayed queued.
  await store.flush();
  assert.equal(db.tables.accounts.size, 1);
  assert.equal(db.tables.organizations.size, 1);
  assert.equal(db.tables.organization_members.size, 1);
});

test("a delta that already landed an earlier group resumes instead of re-sending it", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const first = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });

  // One statement group per tenant, so failing the second call lands the first
  // and leaves the second for the retry.
  db.failBatchCall = 2;
  await assert.rejects(store.flush(), /TENANT_DIRECTORY_STORAGE_UNAVAILABLE/);
  const afterFailure = db.batchCalls;
  assert.equal(db.tables.accounts.size, 1);

  // The retry resumes at the group that did not land. Re-sending the landed one
  // would re-insert its identity row, and that duplicate would be reported as a
  // provisioning race that never happened.
  await store.flush();
  assert.equal(db.batchCalls, afterFailure + 1);
  assert.equal(db.tables.accounts.size, 2);
  assert.equal(db.tables.accounts.has(first.accountId), true);
});

test("a mutation that lands during a write cannot replace the in-flight delta", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const first = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });

  // Hold the drain inside `db.batch()` so the second mutation genuinely arrives
  // while a write is suspended.
  let release = () => {};
  const held = new Promise(resolve => { release = resolve; });
  db.holdBatch = () => held;
  const drained = store.flush();
  const second = store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  release();
  await drained;

  // Both identities are durable and neither tenant was dropped. Replacing the
  // in-flight delta would rebuild from the un-advanced baseline, re-insert the
  // first tenant's identity rows, and have the next drain read that duplicate as
  // a lost provisioning race.
  assert.equal(db.tables.accounts.size, 2);
  assert.equal(db.tables.accounts.has(first.accountId), true);
  assert.equal(db.tables.accounts.has(second.accountId), true);
  assert.equal(store.size(), 2);

  // The isolate converges: a further flush has nothing left to write.
  const calls = db.batchCalls;
  await store.flush();
  assert.equal(db.batchCalls, calls);
});

test("a caller-supplied subscription field that cannot be encoded is a client error", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const planBefore = store.getTenant(tenant.accountId).plan;
  const base = { eventId: "evt_over_long", accountId: tenant.accountId, provider: "stripe", status: "active", planId: "operator" };

  // The billing boundary only turns a `TenantDirectoryError` into a real status;
  // anything else it catches becomes an unmapped 500. An over-long field is the
  // caller's problem, so it has to arrive as one.
  for (const field of ["customerId", "subscriptionId", "currentPeriodEnd", "status"]) {
    assert.throws(
      () => store.applySubscriptionEvent({ ...base, [field]: "x".repeat(1025) }),
      error => error?.code === "BILLING_EVENT_INVALID" && error?.status === 400,
      `${field} must be rejected as a client error`,
    );
  }

  // A rejected event leaves no trace: no plan change, no replay row, no write.
  assert.equal(store.getTenant(tenant.accountId).plan, planBefore);
  assert.equal(store.billingEvents.size, 0);
  assert.equal(db.batchCalls, 0);
});

test("a rejected write puts the tenant record back instead of leaving the edit in memory", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const tenant = store.provisionForIdentity({ subjectId: SUBJECT_A, walletAddress: WALLET_A });
  const other = store.provisionForIdentity({ subjectId: SUBJECT_B, walletAddress: WALLET_B });
  const session = sessionFor(tenant);
  const usageBefore = store.getTenant(tenant.accountId).usage.monthlyMessageAssist;
  const otherPlan = store.getTenant(other.accountId).plan;

  // `consume` increments the counter before it encodes the delta, and one
  // un-encodable record anywhere in the working set fails that encode. Without a
  // real rollback the count would stay spent for the life of the isolate while D1
  // still holds the old value.
  store.tenants.get(other.accountId).plan = "no-such-plan";
  assert.throws(() => store.consume(session, "monthlyMessageAssist", 2), /TENANT_DIRECTORY_STORAGE_INVALID/);
  assert.equal(store.getTenant(tenant.accountId).usage.monthlyMessageAssist, usageBefore);

  // The same counter still works once the record is encodable again.
  store.tenants.get(other.accountId).plan = otherPlan;
  assert.equal(store.consume(session, "monthlyMessageAssist", 2).total, usageBefore + 2);
});

test("an overflowing tenant or billing table is rejected rather than truncated", async () => {
  assert.equal(MAX_TENANTS, 10_000);
  assert.equal(MAX_BILLING_EVENTS, 50_000);

  const tenantsDb = new FakeD1();
  for (let index = 0; index <= MAX_TENANTS; index += 1) {
    const id = `acct_${String(index).padStart(32, "0")}`;
    putRow(tenantsDb, "accounts", accountRow({ id, subjectId: `subject-${index}`, walletAddress: WALLET_A }));
  }
  await assert.rejects(storeOn(tenantsDb).hydrate(), /TENANT_DIRECTORY_STORAGE_CAPACITY_EXCEEDED/);

  const billingDb = new FakeD1();
  for (let index = 0; index <= MAX_BILLING_EVENTS; index += 1) {
    putRow(billingDb, "billing_events", { event_id: `evt_${index}`, account_id: ACCOUNT_A, payload_hash: "a".repeat(64), processed_at: ISO });
  }
  await assert.rejects(storeOn(billingDb).hydrate(), /TENANT_DIRECTORY_STORAGE_CAPACITY_EXCEEDED/);
});

test("the adapter rejects an unusable configuration and freezes its surface", () => {
  assert.throws(() => createD1TenantDirectory({}), /TENANT_DIRECTORY_STORAGE_CONFIG_INVALID/);
  assert.throws(() => createD1TenantDirectory({ db: {} }), /TENANT_DIRECTORY_STORAGE_CONFIG_INVALID/);
  assert.throws(() => createD1TenantDirectory({ db: new FakeD1(), keyVersion: 0 }), /TENANT_DIRECTORY_KEY_VERSION_INVALID/);

  const store = createD1TenantDirectory({ db: new FakeD1(), storageKey: STORAGE_KEY, now: () => NOW });
  assert.equal(typeof store.hydrate, "function");
  assert.equal(Object.isFrozen(store), true);
});
