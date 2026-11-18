import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { grokBroadcastGlobalConfig } from "./grok-broadcast-automation.mjs";
import {
  createGrokStaleLeaseRevoke,
  grokStaleRevokeConfig,
  GROK_STALE_REVOKE_EXECUTE_ROUTE,
  GROK_STALE_REVOKE_DRY_RUN_ROUTE,
  GROK_STALE_REVOKE_TOKEN_TTL_MS,
  parseStaleRevokeDryRunBody,
  parseStaleRevokeExecuteBody,
  unknownClaimStatuses,
} from "./grok-stale-lease-revoke.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { createD1GrokStaleRevokeStore, createMemoryGrokStaleRevokeStore } from "./storage/d1-grok-stale-revoke-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";

// Synthetic fixtures only: no real tenant, lease code, or secret.
const TENANT = `acct_${"r".repeat(32)}`;
const SECRET = `synthetic-${"q".repeat(40)}`;
const NOW = Date.parse("2026-11-17T12:00:00.000Z");
const CONFIG = grokBroadcastGlobalConfig({ NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
const ON = grokStaleRevokeConfig({ GROK_STALE_REVOKE_EXECUTE_ENABLED: "1", UNETWORK_LIVE_MUTATIONS: "1" });
const NO_CLAIMS = { source: "test", read: async ({ licenseIds }) => new Map(licenseIds.map(id => [id, "none"])) };
const code = id => `SYNTHCODE${id.toUpperCase()}WXYZ`;

function zeroWindow() {
  const rows = [];
  for (let ms = Date.parse("2026-08-20T00:00:00.000Z"); ms <= Date.parse("2026-11-17T00:00:00.000Z"); ms += 86_400_000) {
    rows.push({ date: new Date(ms).toISOString().slice(0, 10), uptime: 0, sumMicros: "0", allocationCount: 0, buckets: [] });
  }
  return rows;
}

function harness({ licenses, store = createMemoryGrokStaleRevokeStore(), claimStatuses = NO_CLAIMS, revokeConfig = ON, config = CONFIG, onEnd = () => {} }) {
  const state = new Map(licenses.map(row => [row.id, { history: zeroWindow(), leaseCode: code(row.id), ...row }]));
  const ends = [];
  const reads = [];
  const liveData = {
    async readAuthenticatedSource(_session, source, _p, extra) {
      reads.push(source);
      if (source === "licenses.ids") return [...state.values()].map(row => ({ id: row.id, alias: null, isBound: true, isLeased: row.leaseCode !== null }));
      const row = state.get(extra.licenseId);
      if (source === "licenses.list") return [{ id: row.id, ownerWalletAddress: "0x01", leaseUserId: `user-${row.id}`, validationLastSuccessAt: row.checkin ?? null }];
      if (source === "lease.id-by-license") return row.leaseCode === null ? null : { leaseCode: row.leaseCode, startAt: row.startAt === undefined ? "2026-01-01T00:00:00.000Z" : row.startAt, endAt: "2027-01-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 60 };
      throw new Error(`unexpected ${source}`);
    },
    async readLicenseDailyHistory(_session, { licenseId }) { return state.get(licenseId).history; },
    async readLicensePassLease(_session, licenseId) {
      const row = state.get(licenseId);
      return row.leaseCode === null ? null : { licenseId, leaseCode: row.leaseCode };
    },
  };
  const request = async (path, options) => {
    ends.push({ path, licenseId: options.body.licenseId, at: clock });
    await onEnd(options.body.licenseId);
    state.get(options.body.licenseId).leaseCode = null;
    return true;
  };
  let clock = NOW;
  const revoke = createGrokStaleLeaseRevoke({
    liveData, request, store, config, revokeConfig, claimStatuses,
    requireTenantSession: async tenantId => ({ tenantId, accessToken: "synthetic-access" }),
    authorizeAccount: () => {},
    now: () => clock,
    sleep: async ms => { clock += ms; },
  });
  return { revoke, state, ends, reads, advance: ms => { clock += ms; } };
}

const dry = (h, ids) => h.revoke.dryRun({ tenantId: TENANT, licenseIds: [...ids].sort() });
const exec = (h, token, ids) => h.revoke.execute({ tenantId: TENANT, confirmToken: token, licenseIds: [...ids].sort() });

function sqliteStore(t, { migrate = true } = {}) {
  const db = createSqliteD1();
  if (migrate) db.exec(readMigrationSql());
  t.after(() => db.close());
  return { db, store: createD1GrokStaleRevokeStore({ db }) };
}

test("default resolver holds every lease as claim_status_unknown and issues no token (claims are not visible to NodeHub)", async () => {
  const h = harness({ licenses: [{ id: "lic1" }, { id: "lic2" }], claimStatuses: unknownClaimStatuses });
  const result = await dry(h, ["lic1", "lic2"]);
  assert.deepEqual(result.would_revoke, []);
  assert.deepEqual(result.skipped.map(item => item.reason), ["claim_status_unknown", "claim_status_unknown"]);
  assert.equal(result.confirm_token, null);
  assert.equal(result.claim_status_source, "unavailable");
});

test("claim buckets map to holds; only none and rejected_only release (catches a paid past claim or a new CCV value releasing)", async () => {
  const statuses = { c1: "open", c2: "paid_or_qualified", c3: "needs_review", c4: "approved", c5: "unknown", lp: "none", ok: "none", rj: "rejected_only" };
  const h = harness({
    licenses: Object.keys(statuses).map(id => ({ id })),
    store: createMemoryGrokStaleRevokeStore({ licensePassIds: ["lp"] }),
    claimStatuses: { source: "test", read: async () => new Map(Object.entries(statuses)) },
  });
  const result = await dry(h, Object.keys(statuses));
  assert.deepEqual(Object.fromEntries(result.skipped.map(item => [item.license_id, item.reason])), {
    c1: "early_match_claim_open", c2: "early_match_claim_paid_or_qualified", c3: "early_match_claim_needs_review",
    c4: "claim_status_unknown", c5: "claim_status_unknown", lp: "license_pass_lease",
  });
  assert.deepEqual(result.would_revoke.map(item => item.license_id), ["ok", "rj"]);
  const item = result.would_revoke[0];
  assert.equal(item.lease_code_masked, "****WXYZ");
  assert.equal(JSON.stringify(result).includes(code("ok")), false, "full lease code must never be returned");
  // A caller cannot inject its own claim status.
  assert.throws(() => parseStaleRevokeDryRunBody({ tenantId: TENANT, license_ids: ["ok"], claim_status: "none" }), { code: "GROK_STALE_REVOKE_REQUEST_INVALID" });
});

test("stale rule: missing uptime and no check-in ever is stale; unknown or recent lease start holds (catches the old insufficient-evidence hold and new leases being revoked)", async () => {
  const h = harness({ licenses: [
    { id: "empty", history: [] },
    { id: "nostart", startAt: null },
    { id: "recent", startAt: "2026-09-01T00:00:00.000Z" },
  ] });
  const result = await dry(h, ["empty", "nostart", "recent"]);
  assert.deepEqual(result.would_revoke.map(item => item.license_id), ["empty"]);
  assert.deepEqual(Object.fromEntries(result.skipped.map(item => [item.license_id, item.reasons])), {
    nostart: ["lease_start_unknown"], recent: ["lease_too_recent"],
  });
});

test("batch cap: more than 10 license ids is rejected before any read", () => {
  const ids = Array.from({ length: 11 }, (_, i) => `lic${i}`);
  assert.throws(() => parseStaleRevokeDryRunBody({ tenantId: TENANT, license_ids: ids }), { code: "GROK_STALE_REVOKE_BATCH_TOO_LARGE", status: 400 });
  assert.throws(() => parseStaleRevokeExecuteBody({ tenantId: TENANT, confirm_token: "gsrc1.a.b", license_ids: ids }), { status: 400 });
});

test("a tampered, expired, or other-tenant confirm token is refused without a provider write", async () => {
  const h = harness({ licenses: [{ id: "lic1" }] });
  const { confirm_token: token } = await dry(h, ["lic1"]);
  const [prefix, payload, mac] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), e: NOW + 10 ** 9 })).toString("base64url");
  await assert.rejects(exec(h, `${prefix}.${forged}.${mac}`, ["lic1"]), { code: "GROK_STALE_REVOKE_TOKEN_INVALID" });
  await assert.rejects(exec(h, `${prefix}.${payload}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`, ["lic1"]), { code: "GROK_STALE_REVOKE_TOKEN_INVALID" });
  const other = harness({ licenses: [{ id: "lic1" }], config: grokBroadcastGlobalConfig({ NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: `acct_${"o".repeat(32)}` }) });
  await assert.rejects(other.revoke.execute({ tenantId: `acct_${"o".repeat(32)}`, confirmToken: token, licenseIds: ["lic1"] }), { code: "GROK_STALE_REVOKE_TOKEN_INVALID" });
  h.advance(GROK_STALE_REVOKE_TOKEN_TTL_MS);
  await assert.rejects(exec(h, token, ["lic1"]), { code: "GROK_STALE_REVOKE_TOKEN_EXPIRED", status: 409 });
  assert.equal(h.ends.length, 0);
});

test("execute refuses a license set that differs from the token's set (added, removed, swapped)", async () => {
  const h = harness({ licenses: [{ id: "a" }, { id: "b" }, { id: "c" }] });
  const { confirm_token: token } = await dry(h, ["a", "b"]);
  for (const ids of [["a", "b", "c"], ["a"], ["a", "c"]]) {
    await assert.rejects(exec(h, token, ids), { code: "GROK_STALE_REVOKE_SET_MISMATCH", status: 409 });
  }
  assert.equal(h.ends.length, 0);
  // The mismatches did not spend the token.
  assert.equal((await exec(h, token, ["a", "b"])).summary.revoked, 2);
});

test("execute is disabled (403) when the flag is absent, and the kill switch disables both routes", async () => {
  const off = harness({ licenses: [{ id: "lic1" }], revokeConfig: grokStaleRevokeConfig({ UNETWORK_LIVE_MUTATIONS: "1" }) });
  const { confirm_token: token } = await dry(off, ["lic1"]);
  await assert.rejects(exec(off, token, ["lic1"]), { code: "GROK_STALE_REVOKE_FEATURE_DISABLED", status: 403 });
  assert.equal(off.ends.length, 0);
  const killed = harness({ licenses: [{ id: "lic1" }], config: { ...CONFIG, killSwitch: true } });
  await assert.rejects(dry(killed, ["lic1"]), { code: "GROK_BROADCAST_DISABLED", status: 503 });
  await assert.rejects(exec(killed, token, ["lic1"]), { code: "GROK_BROADCAST_DISABLED", status: 503 });
  assert.equal(killed.reads.length, 0);
});

test("execute writes a dispatching audit row before end-lease and the outcome after; a replayed token never re-attempts", async t => {
  const { db, store } = sqliteStore(t);
  const seenAtDispatch = [];
  const h = harness({
    licenses: [{ id: "lic1" }, { id: "lic2" }],
    store,
    onEnd: async () => { seenAtDispatch.push((await db.prepare("SELECT state FROM grok_stale_revoke_attempts WHERE state = 'dispatching'").all()).results.length); },
  });
  const { confirm_token: token } = await dry(h, ["lic1", "lic2"]);
  const first = await exec(h, token, ["lic1", "lic2"]);
  assert.deepEqual(first.results.map(r => r.status), ["revoked", "revoked"]);
  assert.deepEqual(seenAtDispatch, [1, 1], "the attempt row must land before the provider call");
  assert.ok(h.ends[1].at - h.ends[0].at >= 1_000, "end-lease calls must be paced at least 1 s apart");
  assert.deepEqual(h.ends.map(e => e.path), ["/rest/v1/rpc/licenses_end_license_lease", "/rest/v1/rpc/licenses_end_license_lease"]);
  const rows = (await db.prepare("SELECT license_id, state FROM grok_stale_revoke_attempts ORDER BY license_id").all()).results;
  assert.deepEqual(rows.map(r => [r.license_id, r.state]), [["lic1", "revoked"], ["lic2", "revoked"]]);
  await assert.rejects(exec(h, token, ["lic1", "lic2"]), { code: "GROK_STALE_REVOKE_TOKEN_REPLAYED", status: 409 });
  assert.equal(h.ends.length, 2);
});

test("execute re-checks live state: a new check-in or a replaced lease since dry run is skipped, an ended lease is a recorded no-op", async t => {
  const { db, store } = sqliteStore(t);
  const h = harness({ licenses: [{ id: "ended" }, { id: "fresh" }, { id: "swapped" }], store });
  const { confirm_token: token } = await dry(h, ["ended", "fresh", "swapped"]);
  h.state.get("ended").leaseCode = null;
  h.state.get("fresh").checkin = "2026-11-16T00:00:00.000Z";
  h.state.get("swapped").leaseCode = "SYNTHCODENEWLEASE0001";
  const result = await exec(h, token, ["ended", "fresh", "swapped"]);
  assert.deepEqual(result.results.map(r => [r.license_id, r.status, r.reason]), [
    ["ended", "already_ended", "already_ended"], ["fresh", "skipped", "recent_checkin"], ["swapped", "skipped", "lease_changed"],
  ]);
  assert.equal(h.ends.length, 0);
  const rows = (await db.prepare("SELECT license_id, state FROM grok_stale_revoke_attempts ORDER BY license_id").all()).results;
  assert.deepEqual(rows.map(r => [r.license_id, r.state]), [["ended", "already_ended"], ["fresh", "skipped"], ["swapped", "skipped"]]);
});

test("execute fails closed with no provider write when the audit table is missing", async t => {
  const { store } = sqliteStore(t, { migrate: false });
  const h = harness({ licenses: [{ id: "lic1" }], store });
  const { confirm_token: token } = await dry(harness({ licenses: [{ id: "lic1" }] }), ["lic1"]);
  h.advance(1_000);
  await assert.rejects(exec(h, token, ["lic1"]), { code: "GROK_STALE_REVOKE_AUDIT_UNAVAILABLE", status: 503 });
  assert.equal(h.ends.length, 0);
});

test("BFF wiring: signed execute with the flag absent is 403 and never reaches the provider", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const upstream = [];
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: "8b".repeat(32),
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787", NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    },
    upstreamFetch: async url => { upstream.push(String(url)); return Response.json({}); },
  });
  const post = async (path, body) => {
    const rawBody = JSON.stringify(body);
    const timestamp = Date.now();
    return runNodeHandler(handler, new Request(`http://localhost:8787${path}`, {
      method: "POST", body: rawBody,
      headers: { host: "localhost:8787", "content-type": "application/json", "x-grok-timestamp": String(timestamp),
        "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "POST", path, rawBody }) },
    }));
  };
  const response = await post(GROK_STALE_REVOKE_EXECUTE_ROUTE, { tenantId: TENANT, confirm_token: `gsrc1.e30.${"A".repeat(43)}`, license_ids: ["lic1"] });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "GROK_STALE_REVOKE_FEATURE_DISABLED");
  const unsigned = await runNodeHandler(handler, new Request(`http://localhost:8787${GROK_STALE_REVOKE_DRY_RUN_ROUTE}`, {
    method: "POST", body: "{}", headers: { host: "localhost:8787", "content-type": "application/json" } }));
  assert.equal(unsigned.status, 401);
  assert.equal(upstream.length, 0);
});
