import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewDemo } from "./vercel/preview-demo.mjs";

const env = { VERCEL_ENV: "preview", VERCEL_URL: "nodehub-test.vercel.app" };
const base = "https://" + env.VERCEL_URL;

test("demo cannot replace production or a provisioned backend", () => {
  for (const override of [{ VERCEL_ENV: "production" }, { VERCEL_ENV: "development" }, { NODEHUB_STORAGE_KEY: "configured" }, { NODEHUB_STORAGE_KEY_NEXT: "configured" }]) {
    assert.equal(createPreviewDemo({ ...env, ...override }), null);
  }
});

test("preview allows same-origin synthetic reads and demo exit only", async () => {
  const handle = createPreviewDemo({ ...env, TURSO_DATABASE_URL: "https://unused.invalid" });
  const get = (path, options) => handle(new Request(base + path, options));
  assert.equal((await handle(new Request("https://other.vercel.app/api/session"))).status, 421);
  assert.equal((await get("/api/session", { headers: { host: "other.vercel.app" } })).status, 421);
  assert.equal((await get("/api/demo/session", { headers: { origin: "https://other.example" } })).status, 403);
  assert.equal((await get("/api/dashboard/summary")).status, 401);
  assert.equal((await (await get("/api/session")).json()).data.authenticated, false);
  const start = await get("/api/demo/session");
  assert.equal((await start.json()).data.demo, true);
  const headers = { cookie: start.headers.get("set-cookie").split(";")[0] };
  const session = await get("/api/session", { headers });
  assert.equal((await session.json()).data.source, "synthetic-fixture");
  const summary = await get("/api/dashboard/summary", { headers });
  assert.equal(summary.status, 200);
  assert.match(summary.headers.get("cache-control"), /no-store/);
  assert.equal((await (await get("/api/agent/status", { headers })).json()).data.available, false);
  assert.equal((await get("/api/auth/challenge", { headers })).status, 404);
  assert.equal((await get("/api/licenses", { method: "POST", headers })).status, 405);
  const exit = await get("/api/demo/session", { method: "DELETE", headers });
  assert.match(exit.headers.get("set-cookie"), /Max-Age=0/);
});
