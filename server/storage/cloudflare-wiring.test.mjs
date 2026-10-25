import test from "node:test";
import assert from "node:assert/strict";
import { createBffRequestHandler } from "../bff.mjs";
import { createNodeResponse } from "../runtime/http-bridge.mjs";
import { createCloudflareRuntime } from "../runtime/cloudflare-runtime.mjs";

const STORAGE_KEY = "a1".repeat(32);

/**
 * Minimal D1 stand-in: the wiring test only needs to observe that hydration ran
 * against the binding, not to exercise SQL.
 */
function fakeDb({ failReads = false } = {}) {
  const statements = [];
  const db = {
    statements,
    failReads: failReads ? 1 : 0,
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, " ").trim();
      const statement = {
        sql: normalized,
        bind: () => statement,
        all: async () => {
          if (db.failReads > 0) {
            db.failReads -= 1;
            throw new Error("D1_READ_ERROR");
          }
          statements.push(normalized);
          if (normalized.startsWith("INSERT INTO auth_login_attempts")) return { results: [{ attempt_count: 1 }] };
          return { results: [] };
        },
        run: async () => ({ success: true }),
      };
      return statement;
    },
    async batch(items) {
      // The batches are the hydration writes (`d1-license-index-store`'s retention
      // sweep), so they are recorded the way the reads are.
      for (const item of items) statements.push(item.sql);
      return [];
    },
  };
  return db;
}

function request(overrides = {}) {
  return {
    method: "GET",
    url: "/api/health",
    headers: { host: "localhost:8787" },
    socket: { remoteAddress: "127.0.0.1" },
    async *[Symbol.asyncIterator]() {},
    ...overrides,
  };
}

async function handle(handler, req = request()) {
  const { res, finished, state } = createNodeResponse();
  await handler(req, res);
  await Promise.race([finished, Promise.resolve()]);
  return state();
}

test("the D1 session store requires the Worker Secret before the BFF is built", () => {
  const env = { NODE_ENV: "development", BFF_MODE: "live", DB: fakeDb() };

  assert.throws(() => createBffRequestHandler({ env }), /NODEHUB_STORAGE_KEY_REQUIRED/);
  assert.throws(() => createBffRequestHandler({ env: { ...env, NODEHUB_STORAGE_KEY: "short" } }), /NODEHUB_STORAGE_KEY_REQUIRED/);
  assert.throws(() => createBffRequestHandler({ env: { ...env, DB: { prepare() {} } } }), /D1_BINDING_INVALID/);
});

test("a filesystem store and a D1 binding in one environment is rejected, not silently ranked", () => {
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    DB: fakeDb(),
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    NODEHUB_SESSION_STORE_PATH: "/data/sessions.enc",
    NODEHUB_SESSION_STORE_KEY: "b".repeat(64),
  };

  assert.throws(() => createBffRequestHandler({ env }), /STORAGE_CONFIG_AMBIGUOUS/);

  // The same ambiguity applies to the stores that are not yet D1-backed: a
  // Worker would accept a file path it cannot durably write.
  for (const name of ["NODEHUB_TENANT_STORE_PATH", "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_TENANT_STORE_KEY"]) {
    const mixed = { ...env };
    delete mixed.NODEHUB_SESSION_STORE_PATH;
    delete mixed.NODEHUB_SESSION_STORE_KEY;
    assert.throws(() => createBffRequestHandler({ env: { ...mixed, [name]: name.endsWith("_KEY") ? "c".repeat(64) : "/data/store.enc" } }), /STORAGE_CONFIG_AMBIGUOUS/);
  }
});

test("a request hydrates the D1 store before the handler runs", async () => {
  const db = fakeDb();
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => new Response("{}", { status: 200 }),
  });

  const first = await handle(handler);
  assert.equal(first.status, 200);
  // One hydrate covers every durable adapter: 6 tenant SELECTs, 2 session
  // SELECTs, 1 earning-history SELECT, the fleet-scan store's 1 retained-set
  // SELECT, 4 legacy support-brain SELECTs, and the 2 message-scan SELECTs.
  // Default-off deployments must not require the separately applied run schema.
  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 16);
  assert.equal(db.statements.some(sql => sql.includes("FROM support_runs ")), false);
  // The license-index adapter is registered too, and its hydrate is the one
  // hydration phase that writes: the retention sweep that drops index rows whose
  // window has closed.
  const licenseSweep = [
    "DELETE FROM license_index_records WHERE account_id IN (SELECT account_id FROM license_index_state WHERE updated_at <= ?)",
    "DELETE FROM license_index_state WHERE updated_at <= ?",
  ];
  for (const statement of licenseSweep) assert.ok(db.statements.includes(statement), statement);
  const licenseSweeps = () => db.statements.filter(sql => licenseSweep.includes(sql)).length;
  assert.equal(licenseSweeps(), 2);

  // The memo holds for this isolate: a second request performs no new read.
  await handle(handler);
  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 16);
  assert.equal(licenseSweeps(), 2);
});

test("enabled native assistance hydrates durable runs rather than silently using memory", async () => {
  const db = fakeDb();
  const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY, SUPPORT_ASSIST_ENABLED: "1" } });
  assert.equal((await handle(handler)).status, 200);
  assert.equal(db.statements.some(sql => sql.includes("FROM support_runs ")), true);
});

test("a hydration failure answers 500 and the next request retries instead of failing forever", async () => {
  const db = fakeDb({ failReads: true });
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => new Response("{}", { status: 200 }),
  });

  await assert.rejects(handle(handler), /D1_READ_ERROR/);

  const recovered = await handle(handler);
  assert.equal(recovered.status, 200);
});

test("the deployed staging shape is accepted now that entitlement state is durable", () => {
  // This is the exact environment `wrangler.jsonc` declares for `--env staging`.
  const env = {
    NODE_ENV: "production",
    NODEHUB_DEPLOYMENT: "cloudflare-workers",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: "https://staging.nodehub.example",
    DB: fakeDb(),
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    AUTOMATION_QUEUE: { async send() {} },
  };

  assert.equal(typeof createBffRequestHandler({ env }), "function");
});

test("a named Cloudflare deployment without the D1 binding is still refused", () => {
  // Durability is the thing being proven, not the environment name.
  const env = {
    NODE_ENV: "production",
    NODEHUB_DEPLOYMENT: "cloudflare-workers",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: "https://staging.nodehub.example",
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
  };

  assert.throws(() => createBffRequestHandler({ env }), /PRODUCTION_D1_BINDING_REQUIRED/);
});

test("a write that does not land answers 500 on the Worker path instead of confirming it", async () => {
  const db = fakeDb();
  db.batch = async () => { throw new Error("D1_WRITE_ERROR"); };
  const runtime = createCloudflareRuntime({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "live",
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
      DB: db,
      NODEHUB_STORAGE_KEY: STORAGE_KEY,
    },
    assets: { fetch: async () => new Response("<!doctype html><html></html>", { status: 200 }) },
    upstreamFetch: async () => new Response("{}", { status: 200 }),
  });

  const response = await runtime.fetch(new Request("http://localhost:8787/api/auth/challenge", {
    method: "POST",
    headers: { origin: "http://localhost:8787", "content-type": "application/json" },
    body: JSON.stringify({ address: `0x${"ab".repeat(20)}`, chainId: 8453 }),
  }));

  // The handler buffered a 200, then the flush failed. The bridge replaces it
  // with a clean 500 rather than reporting a challenge that D1 does not have.
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: { code: "INTERNAL_SERVER_ERROR" } });
});

test("session checks and challenges complete while unrelated dashboard hydration is blocked", async t => {
  const db = fakeDb();
  const prepare = db.prepare.bind(db);
  let release, started;
  const blocked = new Promise(resolve => { release = resolve; });
  const loading = new Promise(resolve => { started = resolve; });
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes("FROM earning_history")) {
      const all = statement.all;
      statement.all = async () => { started(); await blocked; return all(); };
    }
    return statement;
  };
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => { throw new Error("challenge must not call the provider"); },
  });
  const dashboard = handle(handler);
  t.after(async () => { release(); await dashboard; });
  await loading;
  const bounded = async operation => {
    let timer;
    try { return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("authentication waited for dashboard storage")), 1000); })]); }
    finally { clearTimeout(timer); }
  };
  const session = await bounded(handle(handler, request({ url: "/api/session" })));
  assert.equal(session.status, 200);
  assert.equal(JSON.parse(session.chunks.join("")).data.authenticated, false);
  const body = JSON.stringify({ address: `0x${"ab".repeat(20)}`, chainId: 1 });
  const challenge = await bounded(handle(handler, request({
    method: "POST", url: "/api/auth/challenge",
    headers: { host: "localhost:8787", origin: "http://localhost:8787", "content-type": "application/json" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body); },
  })));
  assert.equal(challenge.status, 200);
  assert.equal(JSON.parse(challenge.chunks.join("")).ok, true);
  assert.match(challenge.headers.get("set-cookie"), /^nodehub_challenge=/);
  assert.ok(db.statements.some(sql => sql.startsWith("INSERT INTO auth_challenges")), "challenge is committed before its cookie is published");
});

test("public License Pass requests do not wait for dashboard storage", async t => {
  const db = fakeDb();
  const prepare = db.prepare.bind(db);
  let release, started;
  const blocked = new Promise(resolve => { release = resolve; });
  const loading = new Promise(resolve => { started = resolve; });
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes("FROM earning_history")) {
      const all = statement.all;
      statement.all = async () => { started(); await blocked; return all(); };
    }
    return statement;
  };
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => { throw new Error("invalid public requests must not call the provider"); },
  });
  const dashboard = handle(handler);
  t.after(async () => { release(); await dashboard; });
  await loading;
  for (const route of ["/widget.js", "/api/public/license-pass/request", "/api/public/license-pass/claim", "/api/public/license-pass/replay"]) {
    let timer;
    try {
      const response = await Promise.race([
        handle(handler, request({
          url: route, method: route === "/widget.js" ? "GET" : "POST",
          headers: { host: "localhost:8787", origin: "https://partner.example", "content-type": "application/json" },
          async *[Symbol.asyncIterator]() { yield Buffer.from("{}"); },
        })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${route} waited for dashboard storage`)), 1000); }),
      ]);
      const expectedStatus = route === "/widget.js" ? 200 : route.endsWith("/replay") ? 409 : 401;
      assert.equal(response.status, expectedStatus);
    } finally { clearTimeout(timer); }
  }
});

test("concurrent sign-in challenges retain one ordered durable commit queue", async t => {
  const db = fakeDb();
  let release, started;
  const held = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  const batch = db.batch.bind(db);
  let active = 0, maximum = 0;
  db.batch = async items => {
    if (!items.some(item => item.sql.startsWith("INSERT INTO auth_challenges"))) return batch(items);
    active += 1; maximum = Math.max(maximum, active);
    started();
    await held;
    try { return await batch(items); } finally { active -= 1; }
  };
  const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY } });
  const challenge = () => handle(handler, request({
    method: "POST", url: "/api/auth/challenge",
    headers: { host: "localhost:8787", origin: "http://localhost:8787", "content-type": "application/json" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ address: `0x${"ab".repeat(20)}`, chainId: 1 })); },
  }));
  const first = challenge();
  t.after(() => release());
  await writing;
  const second = challenge();
  // Allow the second request to prepare its delta while the first write is
  // deliberately suspended. Neither response may publish before that commit.
  let answered = false;
  void second.then(() => { answered = true; });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(answered, false);
  release();
  const responses = await Promise.all([first, second]);
  assert.equal(maximum, 1, "shared session deltas must not be flushed concurrently");
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
});
