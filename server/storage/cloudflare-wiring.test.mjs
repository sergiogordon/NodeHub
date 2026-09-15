import test from "node:test";
import assert from "node:assert/strict";
import { createBffRequestHandler } from "../bff.mjs";
import { createNodeResponse } from "../runtime/http-bridge.mjs";

const STORAGE_KEY = "a1".repeat(32);

/**
 * Minimal D1 stand-in: the wiring test only needs to observe that hydration ran
 * against the binding, not to exercise SQL.
 */
function fakeDb({ failReads = false } = {}) {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, " ").trim();
      return {
        bind: () => ({ run: async () => ({ success: true }) }),
        all: async () => {
          statements.push(normalized);
          if (failReads) throw new Error("D1_READ_ERROR");
          return { results: [] };
        },
      };
    },
    batch: async () => [],
  };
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

  assert.throws(() => createBffRequestHandler({ env }), /SESSION_STORAGE_CONFIG_AMBIGUOUS/);
});

test("a request hydrates the D1 store before the handler runs", async () => {
  const db = fakeDb();
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => new Response("{}", { status: 200 }),
  });

  const first = await handle(handler);
  assert.equal(first.status, 200);
  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 2);

  // The memo holds for this isolate: a second request performs no new read.
  await handle(handler);
  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 2);
});

test("a hydration failure answers 500 and the next request retries instead of failing forever", async () => {
  let fail = true;
  const db = fakeDb();
  const flaky = {
    ...db,
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        ...statement,
        all: async () => {
          if (fail) { fail = false; throw new Error("D1_READ_ERROR"); }
          return statement.all();
        },
      };
    },
  };
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", DB: flaky, NODEHUB_STORAGE_KEY: STORAGE_KEY },
    upstreamFetch: async () => new Response("{}", { status: 200 }),
  });

  await assert.rejects(handle(handler), /D1_READ_ERROR/);

  const recovered = await handle(handler);
  assert.equal(recovered.status, 200);
});

test("the deployed staging shape is refused while entitlement state is per-isolate", () => {
  // This is the exact environment `wrangler.jsonc` declares for `--env staging`.
  const env = {
    NODE_ENV: "production",
    NODEHUB_DEPLOYMENT: "cloudflare-workers",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: "https://staging.nodehub.example",
    DB: fakeDb(),
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
  };

  assert.throws(() => createBffRequestHandler({ env }), /PRODUCTION_TENANT_STORE_NOT_DURABLE/);
});
