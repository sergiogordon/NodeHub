import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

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
  return { state, db, call, owner, tenantId: row?.id };
}


async function signInAgain(h) {
 const challenge = await h.call("/api/auth/challenge", {address:h.owner.address,chainId:1});
 assert.equal(challenge.status,200);
 const verified = await h.call("/api/auth/verify", {message:challenge.body.message,signature:await h.owner.signMessage({message:challenge.body.message})});
 assert.equal(verified.status,200);
}
test("beta sign-in with stored message-triage opt-in must not create catch-up work",async t=>{
 const h=await harness(t);
 await h.db.prepare("INSERT INTO automation_preferences(tenant_id,reward_review_enabled,message_triage_enabled,uptime_threshold_basis_pts,reward_threshold_micros,updated_at) VALUES (?,0,1,9000,'10000','2026-10-09T12:00:00.000Z') ON CONFLICT(tenant_id) DO UPDATE SET message_triage_enabled=1").bind(h.tenantId).run();
 await signInAgain(h);
 assert.equal(h.state.queued.length,0,"beta login dispatched work");
 assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM automation_runs").first()).n,0);
});
test("beta sign-in with disabled preferences must not resume paused or retry work",async t=>{
 const h=await harness(t),at="2026-10-09T12:00:00.000Z";
 for (const state of ["paused","retry"]) {
  await h.db.prepare("INSERT INTO automation_runs(tenant_id,run_id,kind,schedule_key,state,started_by,started_at,updated_at) VALUES (?,?,'message_triage',?,'paused','test-owner',?,?)").bind(h.tenantId,"run-"+state,"manual:"+state,at,at).run();
  await h.db.prepare("INSERT INTO automation_work_items(work_id,tenant_id,run_id,kind,state,available_at,created_at,updated_at) VALUES (?,?,?,'message_triage',?,?,?,?)").bind("work-"+state,h.tenantId,"run-"+state,state,at,at,at).run();
 }
 await signInAgain(h);
 assert.equal(h.state.queued.length,0,"beta login resumed stored work despite disabled preferences");
 assert.deepEqual((await h.db.prepare("SELECT state FROM automation_work_items ORDER BY work_id").all()).results.map(x=>x.state),["paused","retry"]);
});

test("account sign-in retains opt-in catch-up and paused-work resumption",async t=>{
 const h=await harness(t,false),at="2026-10-09T12:00:00.000Z";
 await h.db.prepare("UPDATE automation_preferences SET message_triage_enabled=1 WHERE tenant_id=?").bind(h.tenantId).run();
 await h.db.prepare("INSERT INTO automation_runs(tenant_id,run_id,kind,schedule_key,state,started_by,started_at,updated_at) VALUES (?,'run-paused','message_triage','manual:paused','paused','test-owner',?,?)").bind(h.tenantId,at,at).run();
 await h.db.prepare("INSERT INTO automation_work_items(work_id,tenant_id,run_id,kind,state,available_at,created_at,updated_at) VALUES ('work-paused',?,'run-paused','message_triage','paused',?,?,?)").bind(h.tenantId,at,at,at).run();
 await signInAgain(h);
 assert.equal(h.state.queued.length,2);
 assert.equal((await h.db.prepare("SELECT state FROM automation_work_items WHERE work_id='work-paused'").first()).state,"queued");
 assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM automation_runs").first()).n,2);
});
