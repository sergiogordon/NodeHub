import assert from "node:assert/strict";
import { test } from "node:test";
import { createBffRequestHandler, licensePassWritesFrozenFromEnv } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
const origin = "http://localhost:5173";
const handler = frozen => createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_WRITES_FROZEN: frozen ? "1" : "0" }, upstreamFetch: async () => { throw new Error("provider must not be reached"); } });
const call = (app, path, method = "GET", body) => runNodeHandler(app, new Request(origin + path, { method, headers: { host: "localhost:5173", origin, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
test("freeze defaults off and malformed flags cannot silently disable it", () => {
  assert.equal(licensePassWritesFrozenFromEnv({}), false); assert.equal(licensePassWritesFrozenFromEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), true);
  assert.throws(() => licensePassWritesFrozenFromEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "true" }), /FREEZE_CONFIG_INVALID/);
});
test("freeze refuses all legacy pass writes before execution, including repeats and malformed bodies", async () => {
  const app = handler(true);
  for (const path of ["/api/license-pass/config", "/api/license-pass/activate", "/api/license-pass/reconcile", "/api/public/license-pass/claim", "/api/public/license-pass/request"]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await call(app, path, "POST", {}); assert.equal(response.status, 503); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
    }
  }
  const read = await call(app, "/api/license-pass/config"); assert.equal(read.status, 200);
  const result = await read.json(); assert.equal(result.maintenance.passWritesFrozen, true); assert.equal(result.data.widget, null); assert.equal(result.data.pool.total, 0);
  assert.equal((await call(app, "/api/license-pass/activity")).status, 200);
  assert.equal((await call(app, "/api/session")).status, 200);
  assert.equal((await call(app, "/api/account/status")).status, 200);
});
test("unfrozen fixture can publish without a provider write", async () => {
  const response = await call(handler(false), "/api/license-pass/config", "POST", { action: "publish", name: "Fixture pass" }); assert.equal(response.status, 200);
});

test("freeze also refuses multipass creation while the list remains readable", async () => {
  const app = handler(true);
  const response = await call(app, "/api/license-pass/passes", "POST", { action: "create", name: "Must not commit" });
  assert.equal(response.status, 503); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
  const read = await call(app, "/api/license-pass/passes"); assert.equal(read.status, 200); const data = (await read.json()).data; assert.deepEqual(data.passes, []); assert.equal(data.maintenance.passWritesFrozen, true);
});
