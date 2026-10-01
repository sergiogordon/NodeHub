import assert from "node:assert/strict";
import { test } from "node:test";
import { createLicensePass, createInMemoryLicensePassStore } from "./license-pass.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations, readMigrationSql } from "./storage/migration-fixtures.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";
import { createLiveData } from "./live-data.mjs";
import { deriveStorageKey, parseStorageKey, sealString } from "./storage/cloudflare-crypto.mjs";

const ACCOUNT = "acct_synthetic_pilot";
const OTHER = "acct_synthetic_other";
const SITE = "https://partner.example";
const START = Date.parse("2026-10-01T00:00:00.000Z");
const context = { tenantId: ACCOUNT };
const policy = { allowedOrigins: [SITE], hardLimit: 10, passExpiresAt: null };
const sessionFor = tenantId => ({ tenantId, walletAddress: tenantId === ACCOUNT ? "0xaaaa" : "0xbbbb", accessToken: "synthetic-provider-session" });

function harness(kind, options = {}) {
  const db = kind === "d1" ? createSqliteD1() : null;
  db?.exec(readMigrationSql());
  const makeStore = () => db ? createD1LicensePassStore({ db, storageKey: "5b".repeat(32) }) : store;
  const store = db ? makeStore() : createInMemoryLicensePassStore();
  const rows = new Map(Array.from({ length: 40 }, (_, i) => [`synthetic-${i}`, { id: `synthetic-${i}`, ownerWalletAddress: "0xaaaa", isLeased: false, isBound: false, flagged: false, inTransit: false }]));
  const writes = [];
  const leases = new Map();
  let clock = START;
  const env = { NODEHUB_LICENSE_PASS_PILOT_TENANT: ACCOUNT, ...options.env };
  const makeFeature = adapter => createLicensePass({
    store: adapter, env, now: () => clock,
    sessions: { requireSession: async ctx => {
      if (!ctx?.tenantId) throw Object.assign(new Error("SESSION_REQUIRED"), { status: 401 });
      return sessionFor(ctx.tenantId);
    } },
    readOwnedLicenses: async (session, ids) => { await options.afterOwnedRead?.(); return ids.map(id => rows.get(id)).filter(row => row?.ownerWalletAddress === session.walletAddress); },
    providerSessionForTenant: async tenant => options.foreignSession ? sessionFor(OTHER) : sessionFor(tenant),
    request: async (path, request) => {
      writes.push({ path, body: request.body });
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        if (options.beforeCreate) await options.beforeCreate();
        const body = request.body;
        leases.set(body.licenseId, { licenseId: body.licenseId, leaseCode: `SYNTHETIC-CODE-${body.licenseId}`, sharePercentage: body.sharePercentage, minUptimePercentage: body.minUptimePercentage, startAt: new Date(clock).toISOString(), endAt: new Date(clock + 30 * 86400000).toISOString() });
      }
    },
    readLeaseCode: async (_session, id) => options.uncertain ? null : leases.get(id) ?? null,
    writeGate: options.disabled ? undefined : () => ({ enabled: true, reason: "SYNTHETIC_TEST_ONLY" }),
    settingsCommand: options.disabled ? undefined : { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: options.disabled ? undefined : { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
  });
  const feature = makeFeature(store);
  const second = makeFeature(db ? makeStore() : store);
  return { feature, second, store, rows, writes, leases, db, env, advance: ms => { clock += ms; }, close: () => db?.close() };
}

async function change(h, widget, action, body = {}, feature = h.feature) {
  const current = (await feature.ownerList(context, widget.widgetId)).data.widget;
  return (await feature.ownerPassUpdate(context, { widgetId: current.widgetId, expectedRevision: current.revision, action, ...body })).data;
}
async function pass(h, name, split, ids, extraPolicy = {}) {
  const created = (await h.feature.ownerPassUpdate(context, { action: "create", name, leaseTerms: { sharePercentage: split, durationMonths: 3, minUptimePercentage: 60, marketplaceOn: false }, policy: { ...policy, ...extraPolicy } })).data;
  assert.equal(created.widget.state, "closed");
  const published = await change(h, created.widget, "publish");
  assert.equal(published.widget.state, "closed", "token rotation must not resume a paused pass");
  await change(h, published.widget, "open");
  if (ids.length) await change(h, published.widget, "add-pool", { licenseIds: ids });
  return { widgetId: published.widget.widgetId, token: published.token };
}
const request = (h, p, key, feature = h.feature, origin = SITE) => feature.request({ ...p, requestKey: `synthetic-request-${key}` }, { origin, clientKey: key });
const creates = h => h.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path);

test("production cannot issue or admit an HTTP claim using an ephemeral store", async () => {
  const h = harness("memory", { env: { NODE_ENV: "production" } });
  try {
    const a = await pass(h, "Ephemeral", 50, ["synthetic-0"]);
    await assert.rejects(() => request(h, a, "ephemeral"), e => e.code === "LICENSE_PASS_DURABLE_STORE_REQUIRED");
    await assert.rejects(() => h.feature.claim({ ...a, requestKey: "synthetic-http-claim-key" }, { origin: SITE, requirePolicy: true }), e => e.code === "LICENSE_PASS_DURABLE_STORE_REQUIRED");
    assert.equal(h.writes.length, 0);
    assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
  } finally { h.close(); }
});

test("fresh owned-license reads retain flags, transit, eligibility and owner identity", async () => {
  const session = sessionFor(ACCOUNT);
  for (const field of ["flagged", "inTransit", "isBound", "isLeased"]) {
    let identityReads = 0;
    const live = createLiveData({ request: async path => {
      if (path.endsWith("licenses_get_all_ids")) {
        identityReads += 1;
        return [{ id: "synthetic-fresh", alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false, ...(identityReads > 1 ? { [field]: true } : {}) }];
      }
      if (path.endsWith("licenses_get_licenses")) return [{ id: "synthetic-fresh", ownerWalletAddress: session.walletAddress, flagged: false, inTransit: false, isBound: false, isLeased: false, flagReason: "Synthetic eligibility fact", leaseState: "not_leased" }];
      throw new Error("unexpected synthetic provider route");
    } });
    const [target] = await live.readLicensePassTargets(session, ["synthetic-fresh"]);
    assert.equal(identityReads, 2);
    assert.equal(target[field], true, `${field} from the latest read must override stale false`);
    assert.equal(target.flagReason, "Synthetic eligibility fact");
    assert.equal(target.leaseState, "not_leased");
    assert.equal(target.ownerWalletAddress, session.walletAddress);
  }
});

for (const kind of ["memory", "d1"]) {
  test(`${kind}: tenant session confusion and a pause or rotation during fresh verification cannot issue`, async () => {
    const foreign = harness(kind, { foreignSession: true });
    try {
      const a = await pass(foreign, "Session", 50, ["synthetic-0"]);
      await assert.rejects(() => request(foreign, a, "wrong-session"), e => e.code === "LICENSE_PASS_SESSION_INVALID");
      assert.equal(foreign.writes.length, 0);
    } finally { foreign.close(); }
    for (const mutation of [{ state: "closed" }, { tokenHash: "aa".repeat(32) }, { allowedOrigins: ["https://other.example"] }]) {
      const options = {};
      const h = harness(kind, options);
      try {
        const a = await pass(h, "Fresh policy", 50, ["synthetic-0"]);
        options.afterOwnedRead = async () => {
          const current = await h.store.readConfigByWidget(a.widgetId);
          await h.store.writeDefinition({ ...current, ...mutation }, current.revision);
        };
        await assert.rejects(() => request(h, a, "policy-changed"));
        assert.equal(h.writes.length, 0);
      } finally { h.close(); }
    }
  });
  test(`${kind}: two independent pools/splits, immutable terms, account isolation and strict settings`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Partner A", 25, ["synthetic-0"]);
      const b = await pass(h, "Partner B", 70, ["synthetic-1"]);
      assert.equal((await h.feature.ownerList(context)).data.passes.length, 2);
      const claimed = await h.feature.claim({ ...a, requestKey: "synthetic-request-original" }, { origin: SITE });
      await change(h, a, "save", { leaseTerms: { sharePercentage: 40 } });
      const issued = await request(h, a, "original");
      assert.equal(issued.data.uloSharePercentage, 25);
      assert.equal((await h.store.readReservationById(claimed.data.passId)).termsSnapshot.durationMonths, 3);
      assert.equal((await request(h, b, "other")).data.uloSharePercentage, 70);
      assert.deepEqual(creates(h).map(write => write.body.licenseId).sort(), ["synthetic-0", "synthetic-1"]);
      assert.deepEqual((await request(h, a, "original")).data, issued.data);
      assert.equal(creates(h).length, 2);
      assert.equal((await h.feature.ownerActivity(context, { widgetId: a.widgetId })).data.allocations.length, 1);
      assert.deepEqual((await h.feature.ownerList({ tenantId: OTHER })).data.passes, []);
      await assert.rejects(() => h.feature.ownerList({ tenantId: OTHER }, a.widgetId), e => e.status === 404);
      await assert.rejects(() => h.feature.ownerPassUpdate({ tenantId: OTHER }, { widgetId: a.widgetId, action: "close", expectedRevision: 1 }), e => e.status === 404);
      await assert.rejects(() => h.feature.ownerList({}), e => e.status === 401);
      await assert.rejects(() => h.feature.ownerPassUpdate(context, { action: "create", tenantId: OTHER }), e => e.status === 400);
      await assert.rejects(() => request(h, { widgetId: b.widgetId, token: a.token }, "confused"), e => e.code === "LICENSE_PASS_TOKEN_INVALID");
      for (const sharePercentage of [-1, 101, 1.5, null, "50"]) await assert.rejects(() => change(h, a, "save", { leaseTerms: { sharePercentage } }), e => e.status === 400);
      await assert.rejects(() => change(h, a, "save", { policy: { allowedOrigins: ["https://partner.example/path"] } }), e => e.code === "LICENSE_PASS_DOMAINS_INVALID");
    } finally { h.close(); }
  });

  test(`${kind}: exclusive pools reject duplicate membership races and allow safe removal`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "A", 30, []);
      const b = await pass(h, "B", 80, []);
      const outcomes = await Promise.all([change(h, a, "add-pool", { licenseIds: ["synthetic-0"] }), change(h, b, "add-pool", { licenseIds: ["synthetic-0"] }, h.second)]);
      assert.equal(outcomes.flatMap(row => row.poolResult).filter(row => row.outcome === "conflict").length, 1);
      assert.equal(outcomes.flatMap(row => row.rejected).filter(row => row.reason === "POOL_CONFLICT").length, 1, "the portal must receive an explicit conflict reason");
      assert.equal((await h.store.countPool(ACCOUNT)).total, 1);
      const entry = (await h.store.listPool(ACCOUNT))[0];
      const winner = entry.widgetId === a.widgetId ? a : b;
      const loser = entry.widgetId === a.widgetId ? b : a;
      assert.equal((await change(h, loser, "remove-pool", { entryIds: [entry.entryId] })).poolResult.refused.length, 1);
      await change(h, winner, "remove-pool", { entryIds: [entry.entryId] });
      assert.equal((await change(h, loser, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome === "conflict", false);
      await request(h, loser, "winner");
      assert.equal((await change(h, loser, "remove-pool", { entryIds: [entry.entryId] })).poolResult.refused.length, 1);
      assert.equal((await change(h, winner, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome, "conflict");
    } finally { h.close(); }
  });

  test(`${kind}: cross-isolate budget and same-key activation have one durable winner`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Capped", 50, Array.from({ length: 12 }, (_, i) => `synthetic-${i}`), { hardLimit: 2 });
      const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => request(h, a, `cap-${i}`, i % 2 ? h.second : h.feature)));
      assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 2);
      assert.equal(creates(h).length, 2);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 2);
      await assert.rejects(() => request(h, a, "exhausted", h.second), e => e.code === "LICENSE_PASS_LIMIT_REACHED");
      const b = await pass(h, "Same key", 65, ["synthetic-20"]);
      const duplicate = await Promise.allSettled([request(h, b, "same", h.feature), request(h, b, "same", h.second)]);
      assert.ok(duplicate.some(row => row.status === "fulfilled"));
      assert.equal(creates(h).filter(write => write.body.licenseId === "synthetic-20").length, 1);
      assert.equal(await h.store.countAdmissions(ACCOUNT, b.widgetId), 1);
      await request(h, b, "same", h.second);
      assert.equal(creates(h).length, 3);
    } finally { h.close(); }
  });

  test(`${kind}: domain, expiry, pilot, rotation and pause fail before writes`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Restricted", 50, ["synthetic-0"]);
      for (const origin of [undefined, "null", "https://evil.example", "https://partner.example.evil", "http://partner.example"]) await assert.rejects(() => request(h, a, `origin-${String(origin)}`, h.feature, origin ?? ""), e => e.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED");
      await change(h, a, "close");
      await assert.rejects(() => request(h, a, "paused"), e => e.code === "LICENSE_PASS_WIDGET_CLOSED");
      const rotated = await change(h, a, "publish");
      assert.equal(rotated.widget.state, "closed");
      await change(h, a, "open");
      await assert.rejects(() => request(h, a, "old-token"), e => e.code === "LICENSE_PASS_TOKEN_INVALID");
      h.env.NODEHUB_LICENSE_PASS_PILOT_TENANT = `${ACCOUNT},${OTHER}`;
      await assert.rejects(() => request(h, { ...a, token: rotated.token }, "pilot"), e => e.code === "LICENSE_PASS_PILOT_NOT_ALLOWED");
      h.env.NODEHUB_LICENSE_PASS_PILOT_TENANT = ACCOUNT;
      await change(h, a, "save", { policy: { passExpiresAt: new Date(START + 1000).toISOString() } });
      h.advance(1001);
      await assert.rejects(() => request(h, { ...a, token: rotated.token }, "expired"), e => e.code === "LICENSE_PASS_EXPIRED");
      assert.equal(h.writes.length, 0);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
    } finally { h.close(); }
  });

  test(`${kind}: fresh flags/transit/ownership and uncertain outcomes never recycle`, async () => {
    for (const field of ["flagged", "inTransit", "isBound", "ownerWalletAddress", "unknownFlags"]) {
      const h = harness(kind);
      try {
        const a = await pass(h, "Fresh", 50, ["synthetic-0"]);
        if (field === "unknownFlags") delete h.rows.get("synthetic-0").flagged;
        else h.rows.get("synthetic-0")[field] = field === "ownerWalletAddress" ? "0xbbbb" : true;
        await assert.rejects(() => request(h, a, field));
        assert.equal(h.writes.length, 0);
      } finally { h.close(); }
    }
    const h = harness(kind, { uncertain: true });
    try {
      const a = await pass(h, "Uncertain", 50, ["synthetic-0"], { hardLimit: 1 });
      await assert.rejects(() => request(h, a, "uncertain"), e => e.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
      h.advance(60 * 60 * 1000);
      await h.store.expireReservations(new Date(START + 60 * 60 * 1000).toISOString());
      await assert.rejects(() => request(h, a, "uncertain", h.second));
      assert.equal(creates(h).length, 1);
      assert.equal((await h.store.countPool(ACCOUNT)).disabled, 1);
      assert.equal((await change(h, a, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome, "conflict");
    } finally { h.close(); }
  });

  test(`${kind}: stale edits and a crash during activation remain fail closed`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Edits", 35, ["synthetic-0"]);
      const current = (await h.feature.ownerList(context, a.widgetId)).data.widget;
      const updates = await Promise.allSettled([h.feature.ownerPassUpdate(context, { action: "save", widgetId: a.widgetId, expectedRevision: current.revision, name: "First" }), h.second.ownerPassUpdate(context, { action: "save", widgetId: a.widgetId, expectedRevision: current.revision, name: "Second" })]);
      assert.equal(updates.filter(row => row.status === "fulfilled").length, 1);
      await assert.rejects(() => h.feature.ownerPassUpdate(context, { action: "close", widgetId: a.widgetId, expectedRevision: current.revision }), e => e.code === "LICENSE_PASS_EDIT_CONFLICT");
      const claim = await h.feature.claim({ ...a, requestKey: "synthetic-crash-request" }, { origin: SITE });
      const held = await h.store.readReservationById(claim.data.passId);
      await h.store.renewReservation({ reservationId: held.reservationId, expectedExpiresAt: held.expiresAt, expiresAt: new Date(START + 30 * 60000).toISOString(), updatedAt: new Date(START + 1).toISOString() });
      await h.store.expireReservations(new Date(START + 31 * 60000).toISOString());
      assert.equal((await h.store.readAllocation(held.reservationId)).state, "ambiguous");
      assert.equal((await h.store.countPool(ACCOUNT)).available, 0);
    } finally { h.close(); }
  });
}

test("legacy migration preserves hashes, terms and rollback tables but pauses imported passes", async () => {
  const db = createSqliteD1();
  try {
    const migrations = readMigrations();
    db.exec(migrations.filter(row => row.name < "0016").map(row => row.sql).join("\n"));
    db.exec(`INSERT INTO license_pass_configs (tenant_id,widget_id,name,terms,state,token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on) VALUES ('acct_legacy','widget_legacy','Legacy','Terms','open','${"ab".repeat(32)}','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z',35,4,60,0)`);
    const at = new Date(START).toISOString();
    const cipher = await sealString(await deriveStorageKey(parseStorageKey("5b".repeat(32)), "license-pass"), "SYNTHETIC-LEGACY-CODE", "license-pass:lease-code:acct_legacy:reservation_legacy");
    await db.prepare("INSERT INTO license_pass_pool (tenant_id,entry_id,license_id,lease_state,state,added_at,updated_at) VALUES ('acct_legacy','entry_legacy','synthetic-legacy','not_leased','assigned',?,?)").bind(at, at).run();
    await db.prepare("INSERT INTO license_pass_reservations (tenant_id,reservation_id,widget_id,entry_id,license_id,claim_hash,state,lease_code,created_at,expires_at,updated_at) VALUES ('acct_legacy','reservation_legacy','widget_legacy','entry_legacy','synthetic-legacy',?,'assigned',?,?,?,?)").bind("cd".repeat(32), cipher, at, new Date(START + 60000).toISOString(), at).run();
    await db.prepare("INSERT INTO license_pass_allocations (tenant_id,reservation_id,state,reason,share_percentage,min_uptime_percentage,created_at,updated_at) VALUES ('acct_legacy','reservation_legacy','issued','READBACK_CONFIRMED',20,75,?,?)").bind(at, at).run();
    db.exec(migrations.find(row => row.name.startsWith("0016")).sql);
    const store = createD1LicensePassStore({ db, storageKey: "5b".repeat(32) });
    const imported = await store.readConfig("acct_legacy");
    assert.equal(imported.state, "closed");
    assert.equal(imported.hardLimit, 0);
    assert.deepEqual(imported.allowedOrigins, []);
    assert.equal(imported.tokenHash, "ab".repeat(32));
    assert.equal(imported.sharePercentage, 35);
    assert.equal((await store.listPool("acct_legacy", { widgetId: "widget_legacy" }))[0].widgetId, "widget_legacy");
    assert.equal((await store.readReservationById("reservation_legacy")).leaseCode, "SYNTHETIC-LEGACY-CODE");
    assert.equal((await store.readAllocation("reservation_legacy")).sharePercentage, 20, "historical issued terms stay authoritative");
    assert.equal((await db.prepare("SELECT lease_code FROM license_pass_reservations WHERE reservation_id='reservation_legacy'").first()).lease_code, cipher, "migration and rollback retain the exact encrypted code");
    await store.writeDefinition({ ...imported, sharePercentage: 70 }, imported.revision);
    assert.equal((await db.prepare("SELECT share_percentage FROM license_pass_configs WHERE tenant_id='acct_legacy'").first()).share_percentage, 35, "old single-pass rollback projection stays frozen after v2 edits");
    assert.equal((await db.prepare("SELECT state FROM license_pass_configs WHERE tenant_id = 'acct_legacy'").first()).state, "open", "rollback config remains intact; source gate must stay off during rollback");
    assert.equal((await db.prepare("PRAGMA integrity_check").first()).integrity_check, "ok");
  } finally { db.close(); }
});
