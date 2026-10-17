import assert from "node:assert/strict";
import { test } from "node:test";
import { createBffRequestHandler, licensePassWritesFrozenFromEnv } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
const origin = "http://localhost:5173";
const handler = frozen => createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_WRITES_FROZEN: frozen ? "1" : "0", NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" }, upstreamFetch: async () => { throw new Error("provider must not be reached"); } });
const call = (app, path, method = "GET", body) => runNodeHandler(app, new Request(origin + path, { method, headers: { host: "localhost:5173", origin, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
test("freeze defaults off and malformed flags cannot silently disable it", () => {
  assert.equal(licensePassWritesFrozenFromEnv({}), false); assert.equal(licensePassWritesFrozenFromEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), true);
  assert.throws(() => licensePassWritesFrozenFromEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "true" }), /FREEZE_CONFIG_INVALID/);
});
test("freeze refuses issuance paths while owner reads stay available", async () => {
  const app = handler(true);
  for (const path of ["/api/public/license-pass/claim", "/api/public/license-pass/request"]) {
    const response = await call(app, path, "POST", {}); assert.equal(response.status, 503); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
  }
  for (const path of ["/api/license-pass/activate"]) {
    const response = await call(app, path, "POST", {}); assert.equal(response.status, 503); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
  }
  const read = await call(app, "/api/license-pass/config"); assert.equal(read.status, 200);
  const result = await read.json(); assert.equal(result.maintenance.passWritesFrozen, true); assert.equal(result.maintenance.issuingPaused, true);
  assert.equal((await call(app, "/api/license-pass/activity")).status, 200);
});
test("freeze still blocks legacy publish that would open a fixture pass", async () => {
  const app = handler(true);
  const response = await call(app, "/api/license-pass/config", "POST", { action: "publish", name: "Frozen legacy" });
  assert.equal(response.status, 503); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
});
test("owner 5xx license pass failures log the code without the request", async () => {
  const lines = [];
  const original = console.error;
  console.error = (...args) => { lines.push(args.map(value => String(value)).join(" ")); };
  try {
    const secret = "secret-token-value-not-for-logs";
    const response = await call(handler(true), "/api/license-pass/config", "POST", { action: "publish", name: "Frozen legacy", token: secret });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
    const logged = lines.filter(line => line.includes("license_pass_owner_request_failed"));
    assert.equal(logged.length, 1);
    assert.deepEqual(JSON.parse(logged[0]), { event: "license_pass_owner_request_failed", code: "LICENSE_PASS_WRITES_FROZEN", status: 503, route: "/api/license-pass/config" });
    assert.equal(logged[0].includes(secret), false);
    assert.equal(logged[0].includes("Frozen"), false);
  } finally {
    console.error = original;
  }
});
test("unfrozen fixture can publish without a provider write", async () => {
  const response = await call(handler(false), "/api/license-pass/config", "POST", { action: "publish", name: "Fixture pass" }); assert.equal(response.status, 200);
});
