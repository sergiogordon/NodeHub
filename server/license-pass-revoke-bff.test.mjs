import assert from "node:assert/strict";
import { test } from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { LICENSE_PASS_REVOKE_ROUTE } from "./license-pass.mjs";

const ORIGIN = "http://localhost:5173";
const CCV = "https://unetwork.crowncapitalventures.us";
const BODY = { token: "synthetic-unknown-token-000000000", requestKey: "11111111-1111-4111-8111-111111111111", email: "synthetic@example.com", reason: "ADMIN" };

function app(t, envPatch = {}) {
  t.mock.method(console, "log", () => {});
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec(readMigrationSql());
  const upstream = [];
  const handler = createBffRequestHandler({
    env: { DB: db, NODEHUB_STORAGE_KEY: "6e".repeat(32), NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: ORIGIN,
      NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0", UNETWORK_LIVE_MUTATIONS: "1", ...envPatch },
    upstreamFetch: async url => { upstream.push(String(url)); throw new Error("no upstream permitted"); },
  });
  const call = ({ body = BODY, path = LICENSE_PASS_REVOKE_ROUTE, type = "application/json", method = "POST", origin = CCV, authorization = null } = {}) => runNodeHandler(handler, new Request(ORIGIN + path, {
    method, headers: { host: "localhost:5173", origin, ...(type ? { "content-type": type } : {}), ...(authorization ? { authorization } : {}) }, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  }));
  const writes = async () => (await db.prepare("select total_changes() as writes").first()).writes;
  return { call, upstream, writes, db };
}

async function expectError(response, status, code) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  const body = JSON.parse(text);
  assert.equal(body.error, code);
  assert.deepEqual(Object.keys(body).sort(), ["error", "requestId"]);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "no-store");
  for (const secret of [BODY.token, BODY.email, BODY.requestKey]) assert.equal(text.includes(secret), false);
}

test("revoke route is disabled by default and answers before reading the body", async t => {
  const { call, upstream, writes } = app(t);
  const before = await writes();
  await expectError(await call(), 503, "LICENSE_PASS_REVOKE_DISABLED");
  await expectError(await call({ body: "{not json", type: "text/plain" }), 503, "LICENSE_PASS_REVOKE_DISABLED");
  await expectError(await call({ method: "GET", type: null }), 405, "METHOD_NOT_ALLOWED");
  assert.equal(await writes(), before);
  assert.deepEqual(upstream, []);
});

test("writes freeze wins over an enabled revoke", async t => {
  const { call, upstream } = app(t, { NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" });
  await expectError(await call(), 503, "LICENSE_PASS_WRITES_FROZEN");
  assert.deepEqual(upstream, []);
});

test("enabled revoke keeps the request route's JSON, query, size and token gates without upstream calls", async t => {
  const { call, upstream, writes } = app(t, { NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1" });
  const before = await writes();
  await expectError(await call({ type: "text/plain" }), 415, "JSON_CONTENT_TYPE_REQUIRED");
  await expectError(await call({ path: `${LICENSE_PASS_REVOKE_ROUTE}?reason=ADMIN` }), 400, "LICENSE_PASS_REQUEST_INVALID");
  const large = await call({ body: { ...BODY, padding: "x".repeat(40000) } });
  assert.equal(large.status, 413);
  await expectError(await call(), 401, "LICENSE_PASS_TOKEN_INVALID");
  await expectError(await call({ body: { ...BODY, reason: "free text" } }), 400, "LICENSE_PASS_REVOKE_REASON_INVALID");
  // Public partner route: a foreign Origin is not rejected by the allowlist.
  await expectError(await call({ origin: "https://partner.example" }), 401, "LICENSE_PASS_TOKEN_INVALID");
  assert.equal(await writes(), before);
  assert.deepEqual(upstream, []);
});

test("revoke preflight is public and credential-free", async t => {
  const { call } = app(t, { NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1" });
  const response = await call({ method: "OPTIONS", type: null, origin: "https://partner.example" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
});


test("operator credential is scoped to revoke and absent configuration disables it", async t => {
  const path = "/api/operator/license-pass/revoke";
  const body = { licenseId: "synthetic-license-123", reason: "ADMIN" };
  const credential = "synthetic-only-operator-credential-0001";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)));
  const hash = Array.from(digest, x => x.toString(16).padStart(2, "0")).join("");
  const off = app(t);
  let response = await off.call({ path, body, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reasonCode, "OPERATOR_REVOKE_DISABLED");
  const configuredWithoutSecret = app(t, { NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1" });
  response = await configuredWithoutSecret.call({ path, body, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 503);
  const disabledAudit = await configuredWithoutSecret.db.prepare("SELECT reason_code FROM license_pass_operator_revoke_audit").first();
  assert.equal(disabledAudit.reason_code, "OPERATOR_REVOKE_DISABLED");
  const enabled = app(t, { NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256: hash });
  response = await enabled.call({ path, body, origin: ORIGIN });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).reasonCode, "OPERATOR_REVOKE_UNAUTHORIZED");
  response = await enabled.call({ path, body, origin: ORIGIN, authorization: "Bearer synthetic-only-operator-credential-0002" });
  assert.equal(response.status, 401);
  response = await enabled.call({ path, body, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reasonCode, "LICENSE_PASS_NOT_FOUND");
  response = await enabled.call({ path, body: "{invalid", origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).reasonCode, "INVALID_REQUEST");
  response = await enabled.call({ path, body: { ...body, idempotencyKey: credential }, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal((await response.json()).reasonCode, "INVALID_REQUEST");
  response = await enabled.call({ path: "/api/license-pass/config", body: {}, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 401);
  const audit = (await enabled.db.prepare("SELECT * FROM license_pass_operator_revoke_audit ORDER BY rowid").all()).results;
  assert.deepEqual(audit.map(row => row.reason_code), ["OPERATOR_REVOKE_UNAUTHORIZED", "OPERATOR_REVOKE_UNAUTHORIZED", "LICENSE_PASS_NOT_FOUND", "INVALID_REQUEST", "INVALID_REQUEST"]);
  assert.ok(audit.every(row => row.actor_label === "operator" && row.provider_end_called === 0));
  assert.ok(!JSON.stringify(audit).includes(credential) && !JSON.stringify(audit).includes(hash));
  assert.deepEqual(enabled.upstream, []);
});

test("operator route never grants CORS to browser origins", async t => {
  const path = "/api/operator/license-pass/revoke";
  const { call } = app(t);
  for (const method of ["POST", "OPTIONS"]) {
    const response = await call({ path, method, origin: ORIGIN, body: {} });
    assert.equal(response.status, method === "POST" ? 503 : 405);
    for (const header of ["access-control-allow-origin", "access-control-allow-credentials", "access-control-allow-methods", "access-control-allow-headers"]) {
      assert.equal(response.headers.get(header), null, `${method} ${header}`);
    }
  }
});

test('bulk operator route requires its capability and audits every submitted item', async t => {
  const path = '/api/operator/license-pass/bulk-revoke', credential = 'synthetic-bulk-operator-credential';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const f = app(t, { NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256: hash });
  const body = { ids: ['unknown', 'unknown', 'bad id'], reason: 'ADMIN', idempotencyKey: 'synthetic-bulk-request-key' };
  assert.equal((await f.call({ path, body, origin: ORIGIN })).status, 401);
  const response = await f.call({ path, body, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).results, [
    { id: 'unknown', status: 'skipped', reason: 'not_found' },
    { id: 'unknown', status: 'skipped', reason: 'duplicate' },
    { id: 'bad id', status: 'skipped', reason: 'invalid_id' },
  ]);
  const audit = (await f.db.prepare('SELECT dry_run, status FROM license_pass_bulk_item_audit ORDER BY rowid').all()).results;
  assert.deepEqual(audit.map(row => [row.dry_run, row.status]), [[1, 'skipped'], [1, 'skipped'], [1, 'skipped']]);
  const disabled = await f.call({ path, body: { ...body, dryRun: false }, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.deepEqual((await disabled.json()).results, [
    { id: 'unknown', status: 'refused' }, { id: 'unknown', status: 'skipped', reason: 'duplicate' },
    { id: 'bad id', status: 'skipped', reason: 'invalid_id' },
  ]);
  assert.deepEqual(f.upstream, []);
  assert.equal((await f.call({ path, method: 'OPTIONS', origin: ORIGIN })).status, 405);
});

test("reissue action uses the scoped operator credential and defaults off", async t => {
  const path = "/api/operator/license-pass/revoke";
  const credential = "synthetic-operator-reissue-credential";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const f = app(t, { NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256: hash, NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1" });
  const body = { action: "reissue", licenseId: "synthetic-license", reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-reissue-route-key" };
  assert.equal((await f.call({ path, body, origin: ORIGIN })).status, 401);
  const response = await f.call({ path, body, origin: ORIGIN, authorization: `Bearer ${credential}` });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reasonCode, "REISSUE_DISABLED");
  assert.deepEqual(f.upstream, []);
  const audit = await f.db.prepare("SELECT status, provider_end_called FROM license_pass_operator_revoke_audit ORDER BY rowid").all();
  assert.deepEqual(audit.results.map(row => [row.status, row.provider_end_called]), [["refused", 0], ["refused", 0]]);
});
