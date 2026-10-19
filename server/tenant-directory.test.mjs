import { assertPrivatePathSync } from "./private-file.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEncryptedFileTenantDirectory, createTenantDirectory, TenantDirectoryError } from "./tenant-directory.mjs";

const walletA = `0x${"a".repeat(40)}`;
const walletB = `0x${"b".repeat(40)}`;

test("billing event identities cannot be reused with different payloads or customers across tenants", () => {
  const directory = createTenantDirectory();
  const a = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletA });
  const b = directory.provisionForIdentity({ subjectId: "provider-b", walletAddress: walletB });
  const event = { eventId: "evt_unique", accountId: a.accountId, customerId: "cus_a", planId: "operator", status: "active" };
  directory.applySubscriptionEvent(event);
  assert.equal(directory.applySubscriptionEvent(event).state, "duplicate");
  assert.throws(() => directory.applySubscriptionEvent({ ...event, planId: "pro" }), { code: "BILLING_EVENT_CONFLICT" });
  assert.throws(() => directory.applySubscriptionEvent({ ...event, accountId: b.accountId }), { code: "BILLING_EVENT_CONFLICT" });
  assert.throws(() => directory.applySubscriptionEvent({ ...event, eventId: "evt_move", accountId: b.accountId }), { code: "BILLING_CUSTOMER_MISMATCH" });
  assert.equal(directory.getTenant(b.accountId).plan, "free");
});

test("metered work excludes concurrent requests and releases its lock after failures", async () => {
  const directory = createTenantDirectory();
  const identity = { subjectId: "provider-a", walletAddress: walletA };
  const tenant = directory.provisionForIdentity(identity);
  const session = { ...identity, tenantId: tenant.accountId, organizationId: tenant.organizationId };
  let finish;
  const pending = directory.runMetered(session, 1, () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(directory.runMetered(session, 1, () => assert.fail("must not run")), { code: "MESSAGE_ASSIST_IN_PROGRESS" });
  finish({ value: "draft", consumed: 1 });
  assert.equal(await pending, "draft");
  await assert.rejects(directory.runMetered(session, 1, async () => { throw new Error("provider down"); }));
  assert.equal(directory.getTenant(tenant.accountId).usage.monthlyMessageAssist, 1);
  await directory.runMetered(session, 1, async () => ({ value: null, consumed: 0 }));
  assert.equal(directory.getTenant(tenant.accountId).usage.monthlyMessageAssist, 1);
});

test("failed persistence rolls back provisioning, usage and billing for safe retries", () => {
  let fail = true;
  const directory = createTenantDirectory({ persistState: () => { if (fail) throw new Error("disk unavailable"); } });
  const identity = { subjectId: "provider-a", walletAddress: walletA };
  assert.throws(() => directory.provisionForIdentity(identity), { code: "TENANT_DIRECTORY_STORAGE_UNAVAILABLE" });
  assert.equal(directory.size(), 0);
  fail = false;
  const tenant = directory.provisionForIdentity(identity);
  const session = { ...identity, tenantId: tenant.accountId, organizationId: tenant.organizationId };
  fail = true;
  assert.throws(() => directory.consume(session, "monthlyMessageAssist", 3));
  assert.equal(directory.getTenant(tenant.accountId).usage.monthlyMessageAssist, 0);
  const event = { eventId: "evt_retry", accountId: tenant.accountId, planId: "operator", status: "active" };
  assert.throws(() => directory.applySubscriptionEvent(event));
  assert.equal(directory.getTenant(tenant.accountId).plan, "free");
  fail = false;
  assert.equal(directory.applySubscriptionEvent(event).state, "applied");
});

test("returned tenant records cannot mutate authorization state", () => {
  const directory = createTenantDirectory();
  const identity = { subjectId: "provider-a", walletAddress: walletA };
  const tenant = directory.provisionForIdentity(identity);
  const session = { ...identity, tenantId: tenant.accountId, organizationId: tenant.organizationId };
  tenant.plan = "pro";
  directory.resolveSession(session).members.length = 0;
  directory.ensureSession(session).tenant.status = "suspended";
  assert.equal(directory.getTenant(tenant.accountId).plan, "free");
  assert.doesNotThrow(() => directory.authorize(session, "account.read"));
});

test("a grandfathered pilot remains usable without a configured subscription", () => {
  const accountId = `acct_${"p".repeat(32)}`;
  const organizationId = `org_${"p".repeat(32)}`;
  const subjectId = "legacy-pilot-owner";
  const tenant = {
    accountId,
    organizationId,
    status: "active",
    plan: "pilot",
    subscription: { provider: null, status: "not_configured", customerId: null, subscriptionId: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, updatedAt: "2026-10-01T00:00:00.000Z" },
    owner: { subjectId, walletAddress: walletA },
    members: [{ subjectId, walletAddress: walletA, role: "owner" }],
    usage: { period: "2026-10", monthlyMessageAssist: 0 },
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  const directory = createTenantDirectory({
    tenants: new Map([[accountId, tenant]]),
    bindings: new Map([[`${subjectId}:${walletA}`, accountId]]),
    subjects: new Map([[subjectId, accountId]]),
  });
  const session = { subjectId, walletAddress: walletA, tenantId: accountId, organizationId };

  assert.doesNotThrow(() => directory.authorize(session, "account.read"));
  assert.equal(directory.publicSession(session).entitlements.planId, "pilot");
  assert.equal(directory.resolveSession(session).plan, "pilot");
});

test("paid subscriptions use Free after non-active status and retain Stripe linkage", () => {
  const directory = createTenantDirectory();
  const identity = { subjectId: "provider-a", walletAddress: walletA };
  const tenant = directory.provisionForIdentity(identity);
  const session = { ...identity, tenantId: tenant.accountId, organizationId: tenant.organizationId };

  directory.applySubscriptionEvent({
    eventId: "evt_scheduled_cancel_active",
    accountId: tenant.accountId,
    planId: "operator",
    status: "active",
    customerId: "cus_transition",
    subscriptionId: "sub_transition",
    cancelAtPeriodEnd: true,
  });
  assert.equal(directory.getTenant(tenant.accountId).plan, "operator", "an active scheduled cancellation retains the legacy stored ID");
  assert.equal(directory.publicSession(session).entitlements.planId, "starter");
  assert.doesNotThrow(() => directory.authorize(session, "account.read"));

  directory.applySubscriptionEvent({
    eventId: "evt_scheduled_cancel_reconciled_starter",
    accountId: tenant.accountId,
    planId: "starter",
    status: "active",
    customerId: "cus_transition",
    subscriptionId: "sub_transition",
    cancelAtPeriodEnd: true,
  });
  assert.equal(directory.getTenant(tenant.accountId).plan, "operator", "canonical Starter reconciliation preserves the stored legacy ID");

  directory.applySubscriptionEvent({
    eventId: "evt_scheduled_cancel_done",
    accountId: tenant.accountId,
    planId: "starter",
    status: "canceled",
    customerId: "cus_transition",
    subscriptionId: "sub_transition",
    cancelAtPeriodEnd: false,
  });
  const canceled = directory.getTenant(tenant.accountId);
  assert.equal(canceled.plan, "free");
  assert.equal(canceled.subscription.customerId, "cus_transition");
  assert.equal(canceled.subscription.subscriptionId, "sub_transition");
  assert.equal(directory.publicSession(session).entitlements.planId, "free");

  for (const status of ["canceled", "unpaid", "past_due", "incomplete", "incomplete_expired", "paused", "unknown"]) {
    directory.applySubscriptionEvent({
      eventId: `evt_${status}`,
      accountId: tenant.accountId,
      planId: "operator",
      status,
      customerId: "cus_transition",
      subscriptionId: "sub_transition",
    });
    const current = directory.getTenant(tenant.accountId);
    assert.equal(current.plan, "free", `${status} is presented and stored as Free`);
    assert.equal(current.subscription.customerId, "cus_transition");
    assert.equal(current.subscription.subscriptionId, "sub_transition");
    assert.equal(directory.publicSession(session).entitlements.limits.monthlyAiRuns, 10);
    assert.doesNotThrow(() => directory.authorize(session, "account.read"));
  }
  for (const planId of ["toString", "constructor", "__proto__", "invalid"]) {
    assert.throws(() => directory.applySubscriptionEvent({ eventId: "evt_invalid", accountId: tenant.accountId, planId, status: "active" }), { code: "BILLING_PLAN_INVALID" });
  }
});

test("tenant directory provisions one account per verified subject-wallet binding", () => {
  const directory = createTenantDirectory({ now: () => Date.parse("2026-09-14T12:00:00.000Z") });
  const first = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletA });
  const same = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: `0x${"A".repeat(40)}` });
  const second = directory.provisionForIdentity({ subjectId: "provider-b", walletAddress: walletB });

  assert.equal(first.accountId, same.accountId);
  assert.notEqual(first.accountId, second.accountId);
  assert.equal(first.organizationId.startsWith("org_"), true);
  assert.equal(first.plan, "free");
  assert.deepEqual(first.members, [{ subjectId: "provider-a", walletAddress: walletA, role: "owner" }]);
  assert.throws(() => directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletB }), { code: "TENANT_SUBJECT_WALLET_CONFLICT" });
});

test("tenant sessions fail closed on account, organization, subject, or wallet substitution", () => {
  const directory = createTenantDirectory();
  const first = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletA });
  const second = directory.provisionForIdentity({ subjectId: "provider-b", walletAddress: walletB });
  const session = { subjectId: "provider-a", walletAddress: walletA, tenantId: first.accountId, organizationId: first.organizationId };

  assert.equal(directory.resolveSession(session).accountId, first.accountId);
  for (const mutated of [
    { ...session, tenantId: second.accountId },
    { ...session, organizationId: second.organizationId },
    { ...session, subjectId: "provider-b" },
    { ...session, walletAddress: walletB },
  ]) assert.throws(() => directory.resolveSession(mutated), (error) => error instanceof TenantDirectoryError && error.code.includes("TENANT_SESSION"));
});

test("entitlement checks and usage accounting are tenant-scoped", () => {
  let now = Date.parse("2026-09-14T12:00:00.000Z");
  const directory = createTenantDirectory({ now: () => now });
  const tenant = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletA });
  const session = { subjectId: "provider-a", walletAddress: walletA, tenantId: tenant.accountId, organizationId: tenant.organizationId };
  assert.doesNotThrow(() => directory.authorize(session, "account.read"));
  assert.doesNotThrow(() => directory.consume(session, "monthlyMessageAssist", 3));
  assert.equal(directory.getTenant(tenant.accountId).usage.monthlyMessageAssist, 3);

  now = Date.parse("2026-10-01T00:00:00.000Z");
  assert.doesNotThrow(() => directory.consume(session, "monthlyMessageAssist", 1));
  assert.equal(directory.getTenant(tenant.accountId).usage.period, "2026-10");
  assert.throws(() => directory.authorize({ ...session, tenantId: "acct_" + "f".repeat(32) }, "account.read"), { code: "TENANT_NOT_FOUND" });
});

test("encrypted tenant directory survives restart without exposing account state", () => {
  const directoryPath = mkdtempSync(join(tmpdir(), "nodehub-tenant-directory-"));
  const filePath = join(directoryPath, "tenants.enc");
  const encryptionKey = Buffer.alloc(32, 9);
  try {
    const first = createEncryptedFileTenantDirectory({ filePath, encryptionKey });
    const tenant = first.provisionForIdentity({ subjectId: "provider-a", walletAddress: walletA });
    const session = { subjectId: "provider-a", walletAddress: walletA, tenantId: tenant.accountId, organizationId: tenant.organizationId };
    first.consume(session, "monthlyMessageAssist", 2);
    const persisted = readFileSync(filePath, "utf8");
    assert.equal(persisted.includes("provider-a"), false);
    assert.equal(persisted.includes(tenant.accountId), false);
    assertPrivatePathSync(filePath);

    const reopened = createEncryptedFileTenantDirectory({ filePath, encryptionKey });
    assert.equal(reopened.size(), 1);
    assert.equal(reopened.getTenant(tenant.accountId).usage.monthlyMessageAssist, 2);
    assert.throws(() => createEncryptedFileTenantDirectory({ filePath, encryptionKey: Buffer.alloc(32, 8) }), /TENANT_DIRECTORY_STORAGE_INVALID/);
  } finally {
    rmSync(directoryPath, { recursive: true, force: true });
  }
});
