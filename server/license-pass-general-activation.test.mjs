import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createLicensePass, hashLicensePassToken } from "./license-pass.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createD1WalletSessionStore } from "./storage/d1-session-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { CAP1_PILOT_ORIGIN } from "./license-pass-cap1-pilot.mjs";
import { LICENSE_PASS_GENERAL_USE_APPROVED } from "./license-pass-general-use.mjs";
import { LICENSE_PASS_SETTINGS_COMMAND, LICENSE_PASS_CREATE_LEASE_COMMAND } from "./license-pass-provider.mjs";

// Simulate the future reviewed approval in an in-memory test bundle only.
// No production source or env override is changed; all egress below is a
// strict synthetic transport that rejects every unlisted request.
let transformed = 0;
const bundled = await build({
  stdin: { contents: 'export { createBffRequestHandler } from "./bff.mjs";', resolveDir: fileURLToPath(new URL(".", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, packages: "external", logLevel: "silent",
  plugins: [{ name: "synthetic-general-approval", setup(builder) {
    builder.onLoad({ filter: /[/\\]license-pass-general-use\.mjs$/ }, args => {
      const source = readFileSync(args.path, "utf8"), needle = "export const LICENSE_PASS_GENERAL_USE_APPROVED = false;";
      assert.equal(source.split(needle).length, 2); transformed += 1;
      return { contents: source.replace(needle, "export const LICENSE_PASS_GENERAL_USE_APPROVED = true;"), loader: "js" };
    });
  } }],
});
assert.equal(transformed, 1);
assert.equal(LICENSE_PASS_GENERAL_USE_APPROVED, false);
const compiled = { exports: {} };
new Function("require", "module", "exports", bundled.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { createBffRequestHandler } = compiled.exports;
const ORIGIN = "http://localhost:5173", KEY = "6b".repeat(32);
const TENANT = `acct_${"a".repeat(32)}`, ORG = `org_${"b".repeat(32)}`, WALLET = `0x${"a".repeat(40)}`;
const IDS = [`0x${"a".repeat(64)}`, `0x${"b".repeat(64)}`];
const TERMS = { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false };

async function harness(t, { pendingOldTerms = false } = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const now = Date.now(), stamp = new Date(now).toISOString(), expiresAt = new Date(now + 86400000).toISOString();
  const session = { tenantId: TENANT, organizationId: ORG, subjectId: "synthetic-general-owner", walletAddress: WALLET, chainId: 1, origin: ORIGIN,
    accessToken: "synthetic-general-access", refreshToken: "synthetic-general-refresh", accessExpires: now + 3600000, expires: now + 7200000 };
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(TENANT, session.subjectId, WALLET, stamp, stamp).run();
  await db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)").bind(ORG, TENANT, "Synthetic general owner", stamp).run();
  await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(ORG, TENANT, session.subjectId, WALLET, stamp).run();
  const sessions = createD1WalletSessionStore({ db, storageKey: KEY });
  sessions.sessions.set("g".repeat(43), session); sessions.persist(); await sessions.flush();
  const store = createD1LicensePassStore({ db, storageKey: KEY }), calls = [], leases = new Map();
  const feature = createLicensePass({ store, env: { NODEHUB_LICENSE_PASS_PILOT_TENANT: TENANT }, sessions: { requireSession: async () => session },
    readOwnedLicenses: async (_session, ids) => ids.map(id => ({ id, isBound: false, isLeased: false, flagged: false, inTransit: false, ownerWalletAddress: WALLET })) });
  let data = (await feature.ownerPassUpdate({}, { action: "create", name: "Synthetic customer rollout", leaseTerms: pendingOldTerms ? { ...TERMS, sharePercentage: 50 } : TERMS,
    policy: { hardLimit: 1, allowedOrigins: [CAP1_PILOT_ORIGIN], passExpiresAt: expiresAt } })).data;
  const update = async (action, body = {}) => {
    data = (await feature.ownerPassUpdate({}, { action, widgetId: data.widget.widgetId, expectedRevision: data.widget.revision, ...body })).data;
    return data;
  };
  await update("publish"); const token = data.token;
  await update("add-pool", { licenseIds: IDS }); await update("open");
  const payload = { token, requestKey: "synthetic-general-request-aaaa" };
  if (pendingOldTerms) {
    await feature.claim({ ...payload, widgetId: data.widget.widgetId }, { origin: CAP1_PILOT_ORIGIN });
    await update("save", { leaseTerms: TERMS });
  }
  const profile = { tenantId: TENANT, widgetId: data.widget.widgetId, licenseIds: IDS, hardLimit: 1, expiresAt, origin: CAP1_PILOT_ORIGIN };
  const env = { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: ORIGIN, DB: db, NODEHUB_STORAGE_KEY: KEY,
    NODEHUB_LICENSE_PASS_GENERAL_USE: "1", NODEHUB_LICENSE_PASS_GENERAL_PROFILES: JSON.stringify([profile]),
    NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: JSON.stringify({ admissionLimit: 1, expiresAt }), NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" };
  const state = { afterSettings: null };
  const upstreamFetch = async (url, options) => {
    const parsed = new URL(url), path = parsed.pathname;
    assert.equal(parsed.hostname, "api.unityedge.io", "synthetic test never permits other hosts");
    assert.equal(options.redirect, "manual"); assert.equal(new Headers(options.headers).get("authorization"), "Bearer synthetic-general-access");
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ path, body });
    if (path.endsWith("licenses_get_all_ids")) return Response.json(IDS.map(id => ({ id, alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false })));
    if (path.endsWith("licenses_get_licenses")) {
      assert.ok(IDS.includes(body.licenseId)); assert.equal(body.take, 1);
      return Response.json([{ id: body.licenseId, ownerWalletAddress: WALLET, isBound: false, isLeased: false, flagged: false, inTransit: false }]);
    }
    if (path === LICENSE_PASS_SETTINGS_COMMAND.path) { await state.afterSettings?.(); return Response.json(null); }
    if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
      leases.set(body.licenseId, { leaseCode: `SYNTHETIC-GENERAL-${body.licenseId}`, startAt: stamp, endAt: new Date(now + 365 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 });
      return Response.json(null);
    }
    if (path.endsWith("get_lease_id_by_license")) return Response.json(leases.get(body.licenseid) ?? null);
    assert.fail(`Unexpected synthetic provider route: ${path}`);
  };
  const app = () => createBffRequestHandler({ env, upstreamFetch });
  const request = (handler, body = payload, origin = CAP1_PILOT_ORIGIN) => runNodeHandler(handler, new Request(ORIGIN + "/api/public/license-pass/request", {
    method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { db, store, feature, update, profile, env, calls, state, payload, app, request };
}

test("synthetic approved general BFF uses real D1 budget, issues once, and frozen replay reads without writes", async t => {
  const h = await harness(t), handler = h.app();
  const responses = await Promise.all([h.request(handler), h.request(handler, { ...h.payload, requestKey: "synthetic-general-request-bbbb" })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409], JSON.stringify(await Promise.all(responses.map(r => r.clone().text()))));
  const winner = responses.find(r => r.status === 200), result = await winner.json();
  const key = responses[0].status === 200 ? h.payload.requestKey : "synthetic-general-request-bbbb";
  assert.equal(result.data.uloSharePercentage, 55); assert.equal(result.data.minimumUptimePercentage, 50);
  assert.equal(h.calls.filter(c => c.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 1);
  assert.equal(await h.store.countAdmissions(TENANT, h.profile.widgetId), 1);
  assert.deepEqual((await (await h.request(h.app(), { ...h.payload, requestKey: key })).json()).data, result.data);
  await h.update("close");
  h.env.NODEHUB_LICENSE_PASS_ISSUING = "0"; h.env.NODEHUB_LICENSE_PASS_WRITES_FROZEN = "1";
  const beforeCalls = h.calls.length, before = await h.db.prepare("SELECT total_changes() AS writes").first();
  const recovered = await h.request(h.app(), { ...h.payload, requestKey: key }); assert.equal(recovered.status, 200);
  assert.deepEqual((await recovered.json()).data, result.data);
  assert.equal((await h.request(h.app(), { ...h.payload, requestKey: "synthetic-general-new-frozen-key" })).status, 503);
  assert.equal(h.calls.length, beforeCalls); assert.deepEqual(await h.db.prepare("SELECT total_changes() AS writes").first(), before);
});

test("synthetic general activation rejects a pending old-terms snapshot before provider work", async t => {
  const h = await harness(t, { pendingOldTerms: true });
  const before = await h.store.readReservationByClaim({ widgetId: h.profile.widgetId, claimHash: await hashLicensePassToken(h.payload.requestKey) });
  assert.equal(before.termsSnapshot.sharePercentage, 50);
  const response = await h.request(h.app()); assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "LICENSE_PASS_RESERVATION_TERMS_CHANGED");
  assert.equal(h.calls.length, 0); assert.deepEqual(await h.store.readReservationById(before.reservationId), before);
});

test("synthetic general command rechecks profile between settings and create", async t => {
  const h = await harness(t);
  h.state.afterSettings = () => { h.env.NODEHUB_LICENSE_PASS_GENERAL_PROFILES = JSON.stringify([{ ...h.profile, hardLimit: 2 }]); };
  const response = await h.request(h.app()); assert.equal(response.status, 502, await response.clone().text());
  assert.equal(h.calls.filter(c => c.path === LICENSE_PASS_SETTINGS_COMMAND.path).length, 1);
  assert.equal(h.calls.filter(c => c.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 0);
  await h.request(h.app()); assert.equal(h.calls.filter(c => c.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 0);
});

test("synthetic general profile rejects foreign origin and unpinned pool before admission", async t => {
  const h = await harness(t);
  assert.equal((await h.request(h.app(), h.payload, "https://foreign.example")).status, 403);
  h.env.NODEHUB_LICENSE_PASS_GENERAL_PROFILES = JSON.stringify([{ ...h.profile, licenseIds: [IDS[0]] }]);
  assert.equal((await h.request(h.app())).status, 403);
  assert.equal(await h.store.countAdmissions(TENANT, h.profile.widgetId), 0); assert.equal(h.calls.length, 0);
});

test("owner UI save renews a stopped rollout with an explicit budget while preserving admissions and token", async t => {
  const h = await harness(t), issued = await h.request(h.app()); assert.equal(issued.status, 200);
  const original = await issued.json(), config = await h.store.readConfigByWidget(h.profile.widgetId);
  h.env.NODEHUB_LICENSE_PASS_ISSUING = "0"; h.env.NODEHUB_LICENSE_PASS_GENERAL_USE = "0";
  const renewedExpiry = new Date(Date.now() + 365 * 86400000).toISOString();
  const saved = await runNodeHandler(h.app(), new Request(ORIGIN + "/api/license-pass/passes", {
    method: "POST", headers: { host: "localhost:5173", origin: ORIGIN, "content-type": "application/json", cookie: `nodehub_session=${"g".repeat(43)}` },
    body: JSON.stringify({ action: "save", widgetId: h.profile.widgetId, expectedRevision: config.revision,
      policy: { hardLimit: 2, passExpiresAt: renewedExpiry, allowedOrigins: [CAP1_PILOT_ORIGIN] } }),
  }));
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await saved.json()).data.token, null);
  assert.equal((await h.store.readConfigByWidget(h.profile.widgetId)).tokenHash, config.tokenHash);
  assert.equal(await h.store.countAdmissions(TENANT, h.profile.widgetId), 1, "UI changes never reset the lifetime count");
  assert.equal((await h.request(h.app(), { ...h.payload, requestKey: "synthetic-general-renewed-key" })).status, 503);
  h.env.NODEHUB_LICENSE_PASS_GENERAL_PROFILES = JSON.stringify([{ ...h.profile, hardLimit: 2, expiresAt: renewedExpiry }]);
  h.env.NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT = JSON.stringify({ admissionLimit: 2, expiresAt: renewedExpiry });
  h.env.NODEHUB_LICENSE_PASS_GENERAL_USE = "1"; h.env.NODEHUB_LICENSE_PASS_ISSUING = "1";
  const second = await h.request(h.app(), { ...h.payload, requestKey: "synthetic-general-renewed-key" });
  assert.equal(second.status, 200, await second.clone().text());
  assert.equal(await h.store.countAdmissions(TENANT, h.profile.widgetId), 2);
  assert.equal(h.calls.filter(c => c.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 2);
  assert.deepEqual((await (await h.request(h.app())).json()).data, original.data);
});
