import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runContractAudit } from "./contract-audit.mjs";

describe("contract registry audit", () => {
  it("requires a redacted fixture and read-only contract for every enabled route", () => {
    const result = runContractAudit();
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.deepEqual(result.enabledRoutes, ["kyc.countries", "bridge.config"]);
    assert.equal(result.enabledFixtureCount, result.enabledRoutes.length);
    assert.equal(result.serviceIntegrationRouteCount, 1);
    assert.equal(result.authContractVerifiedByDefault, false);
    // Pin the exact open gates: flipping any single requirement to verified
    // (for example siwe_nonce_and_replay_verified) must fail this test instead
    // of passing behind an unrelated still-missing requirement.
    assert.deepEqual(result.authContractMissingByDefault, [
      "siwe_nonce_and_replay_verified",
      "signature_wallet_types_verified",
      "captcha_policy_verified",
      "auth_transport_policy_verified",
      "session_cookie_design_approved",
    ]);
    // Exactly two provider writes are approved for live submission. Every other
    // command in every registry must stay review-only, so promoting one is a
    // deliberate edit here rather than a quiet flag flip.
    assert.deepEqual(result.sessionWriteCommands, [
      { id: "licenses.update-alias", liveAccepted: true },
      { id: "licenses.end-lease", liveAccepted: false },
      { id: "lease.extension.extend", liveAccepted: false },
      { id: "lease.extension.request", liveAccepted: false },
      { id: "lease.extension.approve", liveAccepted: false },
      { id: "lease.extension.decline", liveAccepted: false },
      { id: "lease.extension.cancel", liveAccepted: false },
      { id: "licenses.save-settings", liveAccepted: true },
      { id: "licenses.delete-settings", liveAccepted: false },
      { id: "licenses.create-lease", liveAccepted: false },
    ]);
  });
});
