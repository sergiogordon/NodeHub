import assert from "node:assert/strict";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const ORIGIN = "http://localhost:8787";
const LICENSE_ID = "lease-extension-license";
const STORAGE_KEY = "8b".repeat(32);

async function setup(t, { wrongOwner = false } = {}) {
  const account = privateKeyToAccount(generatePrivateKey());
  const subject = "lease-extension-owner-subject";
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const state = { calls: [], writes: 0, endAt: "2027-09-09T00:00:00.000Z", owner: wrongOwner ? `0x${"b".repeat(40)}` : account.address };
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/token")) return Response.json({ access_token: "synthetic-provider-access", refresh_token: "synthetic-provider-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    if (parsed.pathname.endsWith("/user")) {
      const sub = `web3:ethereum:${account.address.toLowerCase()}`;
      return Response.json({ id: subject, identities: [{ id: sub, user_id: subject, provider: "web3", identity_data: { sub } }] });
    }
    state.calls.push({ path: parsed.pathname, authorization: options.headers?.authorization, body: options.body ? JSON.parse(options.body) : undefined });
    assert.equal(options.headers?.authorization, "Bearer synthetic-provider-access");
    if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json([{ id: LICENSE_ID, alias: "Synthetic node", isBound: true, isLeased: true, attested: null }]);
    if (parsed.pathname.endsWith("licenses_get_licenses")) return Response.json([{ id: LICENSE_ID, alias: "Synthetic node", ownerWalletAddress: state.owner, isBound: true, isLeased: true, leaseFrom: "2026-09-09T00:00:00.000Z", leaseTo: state.endAt }]);
    if (parsed.pathname.endsWith("licenses_get_license_settings")) return Response.json([{ licenseId: LICENSE_ID, leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true }]);
    if (parsed.pathname.endsWith("get_lease_id_by_license")) return Response.json({ leaseCode: "synthetic-secret-lease-code", startAt: "2026-09-09T00:00:00.000Z", endAt: state.endAt, sharePercentage: 40, minUptimePercentage: 70 });
    if (parsed.pathname.endsWith("lease_extension_extend")) {
      state.writes += 1;
      assert.deepEqual(JSON.parse(options.body), { p_licenseId: LICENSE_ID, p_durationMonths: 2 });
      state.endAt = "2027-11-09T00:00:00.000Z";
      return Response.json({ error: null });
    }
    throw new Error(`Unexpected synthetic provider request: ${parsed.pathname}`);
  };
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    UNETWORK_ALLOWED_ORIGINS: ORIGIN,
    UNETWORK_LIVE_MUTATIONS: "1",
    DB: db,
  };
  const handler = createBffRequestHandler({ env, upstreamFetch });
  let cookie = "";
  const call = async (path, body) => {
    const response = await runNodeHandler(handler, new Request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin: ORIGIN, host: "localhost:8787", ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const setCookies = response.headers.getSetCookie();
    if (setCookies.length) cookie = setCookies.map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  };
  const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
  assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
  const challengeCookie = cookie;
  const verified = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.notEqual(cookie, challengeCookie);
  return { call, state, db };
}

test("wallet-authenticated BFF extends one owned lease after preview and readback, and safely replays", async t => {
  const h = await setup(t);
  const preview = await h.call("/api/licenses/management/preview", { action: "extend", licenseId: LICENSE_ID, page: 1, durationMonths: 2 });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.liveAccepted, true);
  assert.deepEqual(preview.body.providerFinancials, { price: "not-reported", sideEffects: "unverified" });
  assert.equal(preview.body.proposed.tentativeLeaseEndAt, "2027-11-09T00:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(preview.body), /synthetic-provider-access|synthetic-secret-lease-code|0x[a-f0-9]{40}/i);

  const confirm = await h.call("/api/licenses/management/confirm", { confirmationId: preview.body.confirmationId });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  assert.equal(confirm.body.state, "verified");
  assert.equal(confirm.body.after.leaseEndAt, "2027-11-09T00:00:00.000Z");
  assert.equal(h.state.writes, 1);
  const replay = await h.call("/api/licenses/management/confirm", { confirmationId: preview.body.confirmationId });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.state, "verified");
  assert.equal(h.state.writes, 1);
});

test("BFF refuses an extension when the selected license wallet does not match the signed-in wallet", async t => {
  const h = await setup(t, { wrongOwner: true });
  const preview = await h.call("/api/licenses/management/preview", { action: "extend", licenseId: LICENSE_ID, page: 1, durationMonths: 2 });
  // The shared live read layer rejects a cross-wallet licenses.list row as an
  // upstream subject mismatch before the management route can return its more
  // specific owner-verification error.
  assert.equal(preview.status, 401, JSON.stringify(preview.body));
  assert.equal(h.state.writes, 0);
  assert.equal(h.state.calls.filter(item => item.path.endsWith("lease_extension_extend")).length, 0);
});

test("BFF rechecks provider ownership after preview and refuses a changed owner", async t => {
  const h = await setup(t);
  const preview = await h.call("/api/licenses/management/preview", { action: "extend", licenseId: LICENSE_ID, page: 1, durationMonths: 2 });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  h.state.owner = `0x${"c".repeat(40)}`;

  const confirm = await h.call("/api/licenses/management/confirm", { confirmationId: preview.body.confirmationId });
  assert.notEqual(confirm.status, 200, JSON.stringify(confirm.body));
  assert.equal(h.state.writes, 0);
  assert.equal(h.state.calls.filter(item => item.path.endsWith("lease_extension_extend")).length, 0);
});
