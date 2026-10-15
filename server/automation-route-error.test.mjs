import assert from "node:assert/strict";
import test from "node:test";
import { automationRouteErrorResponse } from "./automation-route-error.mjs";
import { ProviderError } from "./provider-http.mjs";

test("automationRouteErrorResponse passes through ProviderError", () => {
  const resolved = automationRouteErrorResponse(new ProviderError("GROK_BROADCAST_DISABLED", 503), {
    defaultCode: "GROK_BROADCAST_FAILED",
    internalCode: "GROK_BROADCAST_INTERNAL",
    logEvent: "grok_broadcast_route_error",
  });
  assert.equal(resolved.status, 503);
  assert.equal(resolved.code, "GROK_BROADCAST_DISABLED");
  assert.equal(resolved.log, undefined);
});

test("automationRouteErrorResponse maps generic errors to internal code", () => {
  const resolved = automationRouteErrorResponse(new Error("CHECK constraint failed: grok_broadcast_audience_scans_counts"), {
    defaultCode: "GROK_BROADCAST_FAILED",
    internalCode: "GROK_BROADCAST_INTERNAL",
    logEvent: "grok_broadcast_route_error",
  });
  assert.equal(resolved.status, 500);
  assert.equal(resolved.code, "GROK_BROADCAST_INTERNAL");
  assert.match(resolved.log.message, /CHECK constraint/);
  assert.equal(resolved.log.event, "grok_broadcast_route_error");
});
