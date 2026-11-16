import assert from "node:assert/strict";
import { test } from "node:test";
import { createInMemoryLicensePassStore, createLicensePass, hashLicensePassToken, LICENSE_PASS_REPLAY_ROUTE } from "./license-pass.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND, LICENSE_PASS_WRITE_APPROVED } from "./license-pass-provider.mjs";
import { createBffRequestHandler, licensePassIssuingEnabledFromEnv } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { CAP1_PILOT_ORIGIN, cap1PilotIssuingEnabled, assertCap1PilotPolicy } from "./license-pass-cap1-pilot.mjs";

const NOW = Date.parse("2099-01-01T00:00:00.000Z");
const TENANT = `acct_${"a".repeat(32)}`;
const LICENSE = `0x${"a".repeat(64)}`;
const OTHER = `0x${"b".repeat(64)}`;
const WALLET = `0x${"a".repeat(40)}`;
const BFF_SUBJECT = "synthetic-cap1-bff-owner";
const BFF_ORGANIZATION = `org_${"c".repeat(32)}`;
const DEADLINE = new Date(NOW + 3600000).toISOString();
const TERMS = { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false };
function environment() {
  return { NODEHUB_LICENSE_PASS_CAP1_PILOT: "1", NODEHUB_LICENSE_PASS_PILOT_TENANT: TENANT,
    NODEHUB_LICENSE_PASS_PILOT_LICENSE: LICENSE, NODEHUB_LICENSE_PASS_PILOT_EXPIRES_AT: DEADLINE,
    NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" };
}
async function seedBffOwner(db) {
  const at = new Date(NOW).toISOString();
  await db.prepare("INSERT INTO accounts (id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) VALUES (?,?,?,'active','pilot',?,?)").bind(TENANT, BFF_SUBJECT, WALLET, at, at).run();
  await db.prepare("INSERT INTO organizations (id,account_id,name,created_at) VALUES (?,?,?,?)").bind(BFF_ORGANIZATION, TENANT, "Synthetic owner", at).run();
  await db.prepare("INSERT INTO organization_members (organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES (?,?,?,?,'owner',?)").bind(BFF_ORGANIZATION, TENANT, BFF_SUBJECT, WALLET, at).run();
}
const denied = error => error.code === "LICENSE_PASS_CAP1_PILOT_NOT_ALLOWED" && error.status === 403;

test("general approval stays off; activation requires a complete exact bounded runtime profile", () => {
  assert.equal(LICENSE_PASS_WRITE_APPROVED, false);
  assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), false);
  assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" }), true);
  const env = { ...environment(), NODEHUB_LICENSE_PASS_PILOT_WIDGET: `lpw_${"a".repeat(32)}` };
  assert.equal(cap1PilotIssuingEnabled(env, NOW), true);
  assert.equal(licensePassIssuingEnabledFromEnv(env), true);
  for (const key of Object.keys(env)) {
    const incomplete = { ...env };
    delete incomplete[key];
    assert.equal(cap1PilotIssuingEnabled(incomplete, NOW), false, key);
  }
  for (const patch of [
    { NODEHUB_LICENSE_PASS_CAP1_PILOT: "true" }, { NODEHUB_LICENSE_PASS_PILOT_TENANT: "acct_bad" },
    { NODEHUB_LICENSE_PASS_PILOT_LICENSE: OTHER + "," + LICENSE }, { NODEHUB_LICENSE_PASS_PILOT_WIDGET: "bad widget" },
    { NODEHUB_LICENSE_PASS_PILOT_EXPIRES_AT: "2099-01-01" }, { NODEHUB_LICENSE_PASS_PILOT_EXPIRES_AT: new Date(NOW).toISOString() },
  ]) assert.equal(cap1PilotIssuingEnabled({ ...env, ...patch }, NOW), false);
  assert.equal(cap1PilotIssuingEnabled(env, Date.parse(DEADLINE)), false);
});

function harness({ ambiguous = false, expireAfterSettings = false, store: suppliedStore = null, ownerIdentity = null } = {}) {
  let clock = NOW;
  let currentTenant = TENANT;
  const env = { ...environment(), NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0" };
  const store = suppliedStore ?? { ...createInMemoryLicensePassStore() };
  const calls = [];
  let ownedReads = 0;
  let leaseVisible = false;
  const session = () => ({ tenantId: currentTenant, subjectId: BFF_SUBJECT, walletAddress: WALLET, accessToken: "synthetic-session" });
  const feature = createLicensePass({ store, env, now: () => clock,
    sessions: { requireSession: async () => session() }, providerSessionForTenant: async () => session(),
    ...(ownerIdentity ? { resolveTenantOwner: async tenantId => tenantId === ownerIdentity.tenantId ? ownerIdentity : null } : {}),
    readOwnedLicenses: async (_session, ids) => { ownedReads += 1; return ids.map(id => ({ id, isLeased: false, isBound: false, flagged: false, inTransit: false, ownerWalletAddress: WALLET })); },
    request: async path => {
      calls.push(path);
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) leaseVisible = !ambiguous;
      if (expireAfterSettings && path === LICENSE_PASS_SETTINGS_COMMAND.path) clock = Date.parse(DEADLINE);
    },
    readLeaseCode: async (_session, id) => !leaseVisible ? null : ({ licenseId: id, leaseCode: "SYNTHETIC-CAP1-CODE", startAt: new Date(NOW).toISOString(), endAt: "2100-01-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 50 }),
    writeGate: () => ({ enabled: cap1PilotIssuingEnabled(env, clock), reason: "PILOT" }),
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true }, command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
  });
  return { feature, store, env, calls, ownedReads: () => ownedReads, expire: () => { clock = Date.parse(DEADLINE); }, changeTenant: tenant => { currentTenant = tenant; } };
}

async function prepare(state) {
  let data = (await state.feature.ownerPassUpdate({}, { action: "create", name: "Synthetic cap1 pilot", leaseTerms: TERMS,
    policy: { hardLimit: 1, allowedOrigins: [CAP1_PILOT_ORIGIN], passExpiresAt: DEADLINE } })).data;
  const update = async (action, body = {}) => {
    data = (await state.feature.ownerPassUpdate({}, { widgetId: data.widget.widgetId, expectedRevision: data.widget.revision, action, ...body })).data;
    return data;
  };
  await update("publish");
  const token = data.token;
  await update("add-pool", { licenseIds: [LICENSE] });
  state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET = data.widget.widgetId;
  await update("open");
  return { body: { widgetId: data.widget.widgetId, token, requestKey: "synthetic-cap1-request-key-aaaa" }, update };
}

test("owner preparation refuses foreign tenant, nonpilot inventory and cap/terms/origin widening", async () => {
  const state = harness();
  const { body, update } = await prepare(state);
  const readCount = state.ownedReads();
  await assert.rejects(() => update("add-pool", { licenseIds: [OTHER] }), denied);
  assert.equal(state.ownedReads(), readCount, "wrong license must be refused before provider inventory read");
  for (const patch of [{ hardLimit: 2 }, { allowedOrigins: [CAP1_PILOT_ORIGIN, "https://other.example"] }, { passExpiresAt: null }]) {
    await assert.rejects(() => update("save", { policy: patch }), denied);
  }
  for (const patch of [{ sharePercentage: 50 }, { durationMonths: 2 }, { minUptimePercentage: 30 }]) {
    await assert.rejects(() => update("save", { leaseTerms: patch }), denied);
  }
  const config = await state.store.readConfigByWidget(body.widgetId);
  assert.throws(() => assertCap1PilotPolicy(state.env, { ...config, widgetId: "lpw_not_the_pilot" }, { now: NOW }), denied);
  assert.throws(() => assertCap1PilotPolicy(state.env, { ...config, marketplaceOn: true }, { now: NOW }), denied);
  state.changeTenant(`acct_${"b".repeat(32)}`);
  await assert.rejects(() => state.feature.ownerPassUpdate({}, { action: "create", name: "Foreign" }), denied);
  assert.equal((await state.store.readConfigByWidget(body.widgetId)).hardLimit, 1);
  assert.deepEqual(state.calls, []);
});

test("concurrent different keys allocate once; exact replay preserves asymmetric confirmed terms", async () => {
  const state = harness();
  const { body } = await prepare(state);
  const attempts = await Promise.allSettled([
    state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }),
    state.feature.request({ ...body, requestKey: "synthetic-cap1-request-key-bbbb" }, { origin: CAP1_PILOT_ORIGIN }),
  ]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  const winnerIndex = attempts.findIndex(result => result.status === "fulfilled");
  const issued = attempts[winnerIndex].value;
  assert.equal(issued.data.unoSharePercentage, 45);
  assert.equal(issued.data.uloSharePercentage, 55);
  assert.equal(issued.data.minimumUptimePercentage, 50);
  const winningBody = winnerIndex === 0 ? body : { ...body, requestKey: "synthetic-cap1-request-key-bbbb" };
  assert.deepEqual((await state.feature.request(winningBody, { origin: CAP1_PILOT_ORIGIN, clientKey: "synthetic-replay-client" })).data, issued.data);
  assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  assert.equal(await state.store.countAdmissions(TENANT, body.widgetId), 1);
});

test("confirmed same-key recovery stays readable after close/expiry/issuance-off and never mutates storage", async () => {
  const state = harness();
  const { body, update } = await prepare(state);
  const issued = await state.feature.request(body, { origin: CAP1_PILOT_ORIGIN });
  state.expire();
  await update("close");
  state.env.NODEHUB_LICENSE_PASS_ISSUING = "0";
  const before = (await state.store.listReservations(TENANT, { limit: 10, widgetId: body.widgetId }))[0];
  assert.equal(before.claimHash, await hashLicensePassToken(body.requestKey), "durable key digest stays stable across Worker versions while lookup scope binds tenant and widget");
  const writes = [];
  for (const name of Object.keys(state.store).filter(name => /^(write|update|claim|expire|assign|release|retire|renew|remove|reconcile|add)/.test(name))) {
    const original = state.store[name];
    state.store[name] = (...args) => { writes.push(name); return original(...args); };
  }
  const calls = [...state.calls];
  assert.deepEqual((await state.feature.request(body, { origin: CAP1_PILOT_ORIGIN })).data, issued.data);
  assert.deepEqual((await state.feature.recoverAssignedRequest(body, { origin: CAP1_PILOT_ORIGIN })).data, issued.data);
  assert.equal(await state.feature.recoverAssignedRequest({ ...body, requestKey: "synthetic-cap1-request-key-bbbb" }, { origin: CAP1_PILOT_ORIGIN }), null);
  await assert.rejects(() => state.feature.request({ ...body, requestKey: "synthetic-cap1-request-key-bbbb" }, { origin: CAP1_PILOT_ORIGIN }), error => error.code === "LICENSE_PASS_GENERATION_DISABLED");
  await assert.rejects(() => state.feature.recoverAssignedRequest(body, { origin: "https://other.example" }), error => error.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED");
  await assert.rejects(() => state.feature.recoverAssignedRequest({ ...body, token: "synthetic-invalid-token-00000000" }, { origin: CAP1_PILOT_ORIGIN }), error => error.code === "LICENSE_PASS_TOKEN_INVALID");
  assert.deepEqual(state.calls, calls);
  assert.deepEqual(writes, []);
  assert.deepEqual(await state.store.readReservationById(before.reservationId), before);
});

test("replay-only operation returns the stored timestamp and refuses every lookup miss", async () => {
  const state = harness();
  const { body } = await prepare(state);
  const issued = await state.feature.request(body, { origin: CAP1_PILOT_ORIGIN });
  const writes = [];
  for (const name of Object.keys(state.store).filter(name => /^(write|update|claim|expire|assign|release|retire|renew|remove|reconcile|add)/.test(name))) {
    const original = state.store[name];
    state.store[name] = (...args) => { writes.push(name); return original(...args); };
  }
  const calls = [...state.calls];
  const replay = await state.feature.replayAssignedRequest({ token: body.token, requestKey: body.requestKey }, { origin: CAP1_PILOT_ORIGIN });
  assert.deepEqual(replay, { data: { issuedAt: issued.data.issuedAt } });
  assert.equal(Object.hasOwn(replay.data, "leaseCode"), false);
  await assert.rejects(
    () => state.feature.replayAssignedRequest({ token: body.token, requestKey: "synthetic-cap1-request-key-bbbb" }, { origin: CAP1_PILOT_ORIGIN }),
    error => error.code === "LICENSE_PASS_REPLAY_NOT_CONFIRMED" && error.status === 409,
  );
  await assert.rejects(
    () => state.feature.replayAssignedRequest({ token: body.token, requestKey: body.requestKey }, { origin: "https://other.example" }),
    error => error.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED" && error.status === 403,
  );
  assert.deepEqual(state.calls, calls);
  assert.deepEqual(writes, []);
});

test("wrong Origin, absent widget pin and expired window cannot call the provider", async () => {
  const state = harness();
  const { body, update } = await prepare(state);
  await assert.rejects(() => state.feature.request(body, { origin: "https://other.example" }), error => error.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED");
  delete state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET;
  await assert.rejects(() => state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }), error => error.code === "LICENSE_PASS_GENERATION_DISABLED");
  state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET = body.widgetId;
  state.expire();
  await assert.rejects(() => state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }), error => error.code === "LICENSE_PASS_GENERATION_DISABLED");
  await update("close");
  assert.equal((await state.store.readConfigByWidget(body.widgetId)).state, "closed", "stop remains possible after expiry");
  await assert.rejects(() => update("open"), denied);
  assert.deepEqual(state.calls, []);
});

test("recovery rejects foreign records, incomplete issued metadata and rotated old tokens", async () => {
  const state = harness();
  const { body, update } = await prepare(state);
  await state.feature.request(body, { origin: CAP1_PILOT_ORIGIN });
  const reservationRead = state.store.readReservationByClaim;
  const allocationRead = state.store.readAllocationForTenant;
  const recover = payload => state.feature.recoverAssignedRequest(payload ?? body, { origin: CAP1_PILOT_ORIGIN });
  for (const patch of [{ tenantId: `acct_${"b".repeat(32)}` }, { licenseId: OTHER }, { termsSnapshot: { ...TERMS, durationMonths: 2 } }]) {
    state.store.readReservationByClaim = async args => ({ ...await reservationRead(args), ...patch });
    await assert.rejects(recover);
  }
  state.store.readReservationByClaim = reservationRead;
  for (const patch of [null, { state: "ambiguous" }, { tenantId: `acct_${"b".repeat(32)}` }, { reservationId: "lpr_another_record" }, { sharePercentage: 50 }, { minUptimePercentage: null }]) {
    state.store.readAllocationForTenant = async args => patch === null ? null : ({ ...await allocationRead(args), ...patch });
    await assert.rejects(recover, error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
  }
  state.store.readAllocationForTenant = allocationRead;
  const widget = state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET;
  state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET = `lpw_${"b".repeat(32)}`;
  await assert.rejects(recover, denied);
  state.env.NODEHUB_LICENSE_PASS_PILOT_WIDGET = widget;
  state.env.NODEHUB_LICENSE_PASS_CAP1_PILOT = "0";
  assert.equal(await recover(), null);
  state.env.NODEHUB_LICENSE_PASS_CAP1_PILOT = "1";
  await update("publish");
  await assert.rejects(recover, error => error.code === "LICENSE_PASS_TOKEN_INVALID");
  assert.equal(state.calls.filter(path => path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 1);
});

test("expiry between settings and lease create blocks the second command without automatic retry", async () => {
  const state = harness({ expireAfterSettings: true });
  const { body } = await prepare(state);
  await assert.rejects(() => state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }));
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 0);
  await assert.rejects(() => state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }));
  assert.equal(state.calls.length, 1);
  assert.equal(await state.store.countAdmissions(TENANT, body.widgetId), 1);
});

test("unknown provider outcome keeps the sole admission and license locked; no fresh-key retry", async () => {
  const state = harness({ ambiguous: true });
  const { body } = await prepare(state);
  await assert.rejects(() => state.feature.request(body, { origin: CAP1_PILOT_ORIGIN }), error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
  await assert.rejects(() => state.feature.request({ ...body, requestKey: "synthetic-cap1-request-key-bbbb" }, { origin: CAP1_PILOT_ORIGIN }));
  assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  assert.equal(await state.store.countAdmissions(TENANT, body.widgetId), 1);
  assert.equal((await state.store.countPool(TENANT)).disabled, 1);
  const reservation = (await state.feature.ownerActivity({})).data.reservations[0];
  state.expire();
  assert.equal((await state.feature.ownerReconcile({}, { reservationId: reservation.passId })).data.state, "ambiguous");
  assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1, "expired reconciliation reads only");
});

test("frozen BFF only recovers the exact confirmed cap1 record from real SQLite and keeps request validation", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const key = "7c".repeat(32);
    const state = harness({ store: createD1LicensePassStore({ db, storageKey: key }), ownerIdentity: { tenantId: TENANT, subjectId: BFF_SUBJECT, walletAddress: WALLET } });
    const { body, update } = await prepare(state);
    const issued = await state.feature.request(body, { origin: CAP1_PILOT_ORIGIN });
    await update("close");
    const origin = "http://localhost:5173";
    const env = { ...state.env, DB: db, NODEHUB_STORAGE_KEY: key, NODE_ENV: "development", BFF_MODE: "live",
      UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1", NODEHUB_LICENSE_PASS_ISSUING: "0" };
    await seedBffOwner(db);
    let upstream = 0;
    const app = createBffRequestHandler({ env, upstreamFetch: async () => { upstream += 1; throw new Error("no upstream permitted"); } });
    const call = (payload = body, path = "/api/public/license-pass/request", type = "application/json", originHeader = CAP1_PILOT_ORIGIN) => runNodeHandler(app, new Request(origin + path, {
      method: "POST", headers: { host: "localhost:5173", origin: originHeader, "content-type": type }, body: JSON.stringify(payload),
    }));
    const before = await db.prepare("select total_changes() as writes").first();
    const recovered = await call();
    assert.equal(recovered.status, 200, await recovered.clone().text());
    assert.deepEqual((await recovered.json()).data, issued.data);
    const replay = await call({ token: body.token, requestKey: body.requestKey }, LICENSE_PASS_REPLAY_ROUTE);
    assert.equal(replay.status, 200, await replay.clone().text());
    const replayText = await replay.text();
    const replayBody = JSON.parse(replayText);
    const { requestId, ...replayEnvelope } = replayBody;
    assert.match(requestId, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(replayEnvelope, { version: 1, route: LICENSE_PASS_REPLAY_ROUTE, state: "ok", data: { issuedAt: issued.data.issuedAt } });
    assert.equal(replayText.includes("SYNTHETIC-CAP1-CODE"), false);
    assert.equal((await call({ token: body.token, requestKey: "synthetic-cap1-replay-missing-key" }, LICENSE_PASS_REPLAY_ROUTE)).status, 409);
    assert.equal((await call({ token: "synthetic-invalid-token-00000000", requestKey: body.requestKey }, LICENSE_PASS_REPLAY_ROUTE)).status, 401);
    assert.equal((await call({ token: body.token, requestKey: body.requestKey }, LICENSE_PASS_REPLAY_ROUTE, "application/json", "https://other.example")).status, 403);
    assert.equal((await call(body, `${LICENSE_PASS_REPLAY_ROUTE}?extra=1`)).status, 400);
    assert.equal((await call(body, LICENSE_PASS_REPLAY_ROUTE, "text/plain")).status, 415);
    assert.equal((await call({ ...body, requestKey: "synthetic-cap1-frozen-new-key" })).status, 503);
    assert.equal((await call(body, "/api/public/license-pass/claim")).status, 503);
    assert.equal((await call(body, "/api/public/license-pass/request?extra=1")).status, 400);
    assert.equal((await call(body, "/api/public/license-pass/request", "text/plain")).status, 415);
    assert.equal((await call({ ...body, padding: "x".repeat(40000) })).status, 413);
    assert.deepEqual(await db.prepare("select total_changes() as writes").first(), before);
    assert.equal(upstream, 0);
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  } finally { db.close(); }
});

test("replay-only BFF refuses missing and reserved keys with issuance enabled and no write fallback", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const key = "7d".repeat(32);
    const state = harness({ store: createD1LicensePassStore({ db, storageKey: key }), ownerIdentity: { tenantId: TENANT, subjectId: BFF_SUBJECT, walletAddress: WALLET } });
    const { body } = await prepare(state);
    const origin = "http://localhost:5173";
    const env = { ...state.env, DB: db, NODEHUB_STORAGE_KEY: key, NODE_ENV: "development", BFF_MODE: "live",
      UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0", NODEHUB_LICENSE_PASS_ISSUING: "1" };
    await seedBffOwner(db);
    const upstreamCalls = [];
    const app = createBffRequestHandler({ env, upstreamFetch: async url => { upstreamCalls.push(String(url)); throw new Error("replay route must not call upstream"); } });
    const call = requestKey => runNodeHandler(app, new Request(origin + LICENSE_PASS_REPLAY_ROUTE, {
      method: "POST", headers: { host: "localhost:5173", origin: CAP1_PILOT_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token: body.token, requestKey }),
    }));

    const beforeMissing = await db.prepare("select total_changes() as writes").first();
    const missing = await call("synthetic-cap1-replay-unassigned-key");
    assert.equal(missing.status, 409, await missing.clone().text());
    assert.equal((await missing.json()).error.code, "LICENSE_PASS_REPLAY_NOT_CONFIRMED");
    assert.deepEqual(await db.prepare("select total_changes() as writes").first(), beforeMissing);
    assert.deepEqual(upstreamCalls, []);

    const reservedKey = "synthetic-cap1-replay-reserved-key";
    const reserved = await state.feature.claim({ ...body, requestKey: reservedKey }, { origin: CAP1_PILOT_ORIGIN });
    assert.equal(reserved.data.state, "reserved");
    const beforeReserved = await db.prepare("select total_changes() as writes").first();
    const unsettled = await call(reservedKey);
    assert.equal(unsettled.status, 409, await unsettled.clone().text());
    assert.equal((await unsettled.json()).error.code, "LICENSE_PASS_REPLAY_NOT_CONFIRMED");
    assert.deepEqual(await db.prepare("select total_changes() as writes").first(), beforeReserved);
    assert.deepEqual(upstreamCalls, []);
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 0);
  } finally { db.close(); }
});

test("expired paused cap-one can quarantine an interrupted activation with issuance off and no provider writes", async () => {
  const state = harness();
  const { body, update } = await prepare(state);
  const claim = await state.feature.claim(body, { origin: CAP1_PILOT_ORIGIN });
  const r = await state.store.readReservationById(claim.data.passId);
  await state.store.renewReservation({ reservationId: r.reservationId, expectedExpiresAt: r.expiresAt, expiresAt: new Date(NOW + 30 * 60000).toISOString(), updatedAt: new Date(NOW + 1).toISOString() });
  await update("close");
  state.env.NODEHUB_LICENSE_PASS_ISSUING = "0";
  state.expire();
  const result = await state.feature.ownerReconcile({}, { reservationId: r.reservationId });
  assert.equal(result.data.state, "ambiguous");
  assert.equal((await state.store.readReservationById(r.reservationId)).state, "released");
  assert.equal((await state.store.readAllocation(r.reservationId)).state, "ambiguous");
  assert.deepEqual(state.calls, []);
  assert.equal(await state.store.countAdmissions(TENANT, body.widgetId), 1);
});
