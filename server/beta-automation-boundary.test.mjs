import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { getAutomationStatus, getRewardReviewDashboard } from "../src/lib/bff-client.ts";

const origin = "http://localhost:5173";
async function harness(t, beta = true, signIn = true) {
  const owner = privateKeyToAccount(generatePrivateKey());
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const state = { cookie: "", providerCalls: 0, queued: [] };
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, DB: db, NODEHUB_STORAGE_KEY: "ab".repeat(32), ...(beta ? { NODEHUB_RELEASE_CHANNEL: "beta" } : {}), AUTOMATION_QUEUE: { send: async value => { state.queued.push(value); } } },
    upstreamFetch: async url => {
      state.providerCalls++;
      const path = new URL(url).pathname;
      if (path === "/auth/v1/token") return Response.json({ access_token: "test-access", refresh_token: "test-refresh", expires_in: 3600, token_type: "bearer", user: { id: "test-owner" } });
      if (path === "/auth/v1/user") { const identity = `web3:ethereum:${owner.address.toLowerCase()}`; return Response.json({ id: "test-owner", identities: [{ id: identity, user_id: "test-owner", provider: "web3", identity_data: { sub: identity } }] }); }
      assert.fail("Automation boundary must not dispatch provider work: " + path);
    },
  });
  const call = async (path, body, requestOrigin = origin) => {
    const response = await runNodeHandler(handler, new Request(origin + path, { method: body === undefined ? "GET" : "POST", headers: { origin: requestOrigin, cookie: state.cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    if (response.headers.getSetCookie().length) state.cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  };
  if (signIn) {
    const challenge = await call("/api/auth/challenge", { address: owner.address, chainId: 1 });
    assert.equal(challenge.status, 200);
    const verified = await call("/api/auth/verify", { message: challenge.body.message, signature: await owner.signMessage({ message: challenge.body.message }) });
    assert.equal(verified.status, 200);
  }
  const row = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("test-owner").first();
  return { state, db, call, tenantId: row?.id };
}

test("beta automation commands cannot write preferences, create work or dispatch provider calls", async t => {
  const h = await harness(t);
  const providerBefore = h.state.providerCalls;
  const before = await h.db.prepare("SELECT * FROM automation_preferences WHERE tenant_id = ?").bind(h.tenantId).first();
  for (const [path, body] of [["preferences", { rewardReviewEnabled: false, messageTriageEnabled: true }], ["run", { kind: "message_triage" }], ["run", { kind: "reward_review" }], ["retry", { runId: "run-existing" }]]) {
    const response = await h.call("/api/automation/" + path, body);
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, "BETA_AUTOMATION_NOT_CONNECTED");
  }
  assert.deepEqual(await h.db.prepare("SELECT * FROM automation_preferences WHERE tenant_id = ?").bind(h.tenantId).first(), before);
  for (const table of ["automation_runs", "automation_work_items", "message_scan_runs"]) assert.equal((await h.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first()).count, 0);
  assert.equal(h.state.queued.length, 0);
  assert.equal(h.state.providerCalls, providerBefore);
});

test("beta reads preserve real stored preferences/history and suppress unconnected schedule claims", async t => {
  const h = await harness(t);
  const time = "2026-10-09T12:00:00.000Z";
  await h.db.prepare("INSERT INTO automation_preferences (tenant_id,reward_review_enabled,message_triage_enabled,uptime_threshold_basis_pts,reward_threshold_micros,updated_at) VALUES (?,0,1,9000,'10000',?) ON CONFLICT(tenant_id) DO UPDATE SET message_triage_enabled = 1").bind(h.tenantId,time).run();
  await h.db.prepare("INSERT INTO automation_runs (tenant_id,run_id,kind,schedule_key,state,started_by,started_at,updated_at,finished_at) VALUES (?,'run-history','message_triage','manual:history','completed','test-owner',?,?,?)").bind(h.tenantId,time,time,time).run();
  for (const path of ["/api/automation/status", "/api/automation/preferences", "/api/reward-review"]) {
    const response = await h.call(path); assert.equal(response.status, 200);
    const status = path === "/api/automation/status" ? response.body.data : response.body.data.status;
    assert.equal(status.executionAvailable, false); assert.equal(status.executionContext, "isolated-beta");
    assert.equal(status.executionGateCode, "BETA_AUTOMATION_NOT_CONNECTED");
    assert.equal(status.preferences.messageTriageEnabled, true); assert.equal(status.latestMessageRun.runId, "run-history");
    assert.equal(status.latestMessageRun.state, "completed"); assert.equal(status.nextMessageRun, null); assert.equal(status.nextRewardRun, null);
  }
  assert.equal(h.state.queued.length, 0);
});

test("origin and unauthenticated read boundaries are retained", async t => {
  const h = await harness(t, true, false);
  const anonymous = await h.call("/api/automation/status"); assert.equal(anonymous.status, 401);
  const foreign = await h.call("/api/automation/run", { kind: "message_triage" }, "https://foreign.example"); assert.equal(foreign.status, 403);
  assert.equal(h.state.providerCalls, 0); assert.equal(h.state.queued.length, 0);
});

test("account deployment retains real preference saves and one queued manual run", async t => {
  const h = await harness(t, false);
  const saved = await h.call("/api/automation/preferences", { rewardReviewEnabled: false, messageTriageEnabled: true, uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000" });
  assert.equal(saved.status, 200); assert.equal(saved.body.data.messageTriageEnabled, true);
  const status = await h.call("/api/automation/status"); assert.equal(status.status, 200);
  assert.equal(status.body.data.executionAvailable, true); assert.equal(status.body.data.executionContext, "account"); assert.equal(status.body.data.executionGateCode, null);
  assert.equal(typeof status.body.data.nextMessageRun, "string");
  const run = await h.call("/api/automation/run", { kind: "message_triage" });
  assert.equal(run.status, 200); assert.equal(run.body.data.state, "queued"); assert.equal(h.state.queued.length, 1);
});

const status = { executionAvailable: false, executionContext: "isolated-beta", executionGateCode: "BETA_AUTOMATION_NOT_CONNECTED", preferences: { messageTriageEnabled: true }, providerSemanticsVerified: false, connectionStatus: "connected", nextRewardRun: null, nextMessageRun: null, recentRuns: [] };
const reply = data => async () => Response.json({ version: 1, route: "/api/automation/status", state: "ok", data });
test("client accepts truthful capability but rejects missing, inconsistent or coercible execution authority", async () => {
  assert.equal((await getAutomationStatus(reply(status))).executionAvailable, false);
  for (const change of [{ executionAvailable: true }, { executionAvailable: "false" }, { executionAvailable: undefined }, { executionContext: "account" }, { executionGateCode: null }, { nextMessageRun: "2026-10-10T08:00:00Z" }, { recentRuns: null }]) await assert.rejects(getAutomationStatus(reply({ ...status, ...change })), { code: "AUTOMATION_RESULT_INVALID" });
  assert.equal((await getAutomationStatus(reply({ ...status, executionAvailable: true, executionContext: "account", executionGateCode: null }))).executionAvailable, true);
});
test("reward dashboard cannot smuggle an inconsistent automation capability", async () => {
  const response = data => async () => Response.json({ version: 1, route: "/api/reward-review", state: "ok", data });
  await assert.rejects(getRewardReviewDashboard(response({ status: { ...status, executionAvailable: true }, cases: [], drafts: [] })), { code: "AUTOMATION_RESULT_INVALID" });
});
