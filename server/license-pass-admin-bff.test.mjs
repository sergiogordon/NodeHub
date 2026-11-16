import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";

test("admin tool routes are disabled by default and require an owner session when enabled", async () => {
  const origin = "http://localhost:5173";
  let upstreamCalls = 0;
  const call = async (enabled, path) => {
    const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: enabled ? "1" : "0" },
      upstreamFetch: async () => { upstreamCalls++; throw new Error("unexpected upstream"); } });
    return runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json" }, body: "{}" }));
  };
  for (const path of ["/api/license-pass/admin/alias", "/api/license-pass/admin/terms/preview", "/api/license-pass/admin/terms/confirm", "/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"]) {
    assert.equal((await call(false, path)).status, 404);
    assert.equal((await call(true, path)).status, 401);
  }
  assert.equal(upstreamCalls, 0);
});
