import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runContractAudit } from "./contract-audit.mjs";
import { SOURCE_ONLY_UPSTREAM_ROUTES } from './source-routes.mjs';

describe("contract registry audit", () => {
  it("keeps the group move and uptime calls disabled until verified", () => {
    for (const id of ["license.group-members.move", "statistics.license-uptime-7d"]) {
      const route = SOURCE_ONLY_UPSTREAM_ROUTES[id];
      assert.equal(route.enabled, false);
      assert.equal(route.safety, "write-unknown");
    }
  });

  it("new invoice literals remain disabled and untrusted", () => {
    for (const id of ["invoice.profile-get", "invoice.profile-save", "invoice.for-withdrawal", "invoice.regenerate"]) {
      assert.equal(SOURCE_ONLY_UPSTREAM_ROUTES[id].enabled, false);
      assert.equal(SOURCE_ONLY_UPSTREAM_ROUTES[id].safety, "write-unknown");
    }
  });
  it('new UGrid names remain inventory-only write-unknown with no trusted capability',()=>{
    for(const id of ['ugrid.summary','ugrid.list','ugrid.enrolment-end','ugrid.enrol']){
      assert.equal(SOURCE_ONLY_UPSTREAM_ROUTES[id].enabled,false);
      assert.equal(SOURCE_ONLY_UPSTREAM_ROUTES[id].safety,'write-unknown');
    }
  });
  it('protocol_forwarding names are registered inventory-only write-unknown with the exact upstream paths',()=>{
    const rpcs=['get_state','opt_in','pause','resume','get_current','accept','decline'];
    const fns=['offer_share','report'];
    const expected=[...rpcs.map(n=>['protocol-forwarding.'+n.replace(/_/g,'-'),'/rest/v1/rpc/protocol_forwarding_'+n]),...fns.map(n=>['protocol-forwarding.'+n.replace(/_/g,'-'),'/functions/v1/protocol_forwarding_'+n])];
    for(const [id,path] of expected){
      const r=SOURCE_ONLY_UPSTREAM_ROUTES[id];
      assert.equal(r.path,path);assert.equal(r.method,'POST');assert.equal(r.enabled,false);assert.equal(r.safety,'write-unknown');
    }
    assert.equal(runContractAudit().ok,true);
  });
  it("requires a redacted fixture and read-only contract for every enabled route", () => {
    const result = runContractAudit();
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.deepEqual(result.enabledRoutes, ["kyc.countries", "bridge.config"]);
    assert.equal(result.enabledFixtureCount, result.enabledRoutes.length);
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
    // Only the explicitly source-reviewed provider writes are approved for live submission. Every other
    // command in every registry must stay review-only, so promoting one is a
    // deliberate edit here rather than a quiet flag flip.
    assert.deepEqual(result.sessionWriteCommands, [
      { id: "licenses.update-alias", liveAccepted: true },
      { id: "licenses.end-lease", liveAccepted: true },
      { id: "lease.extension.extend", liveAccepted: true },
      { id: "license-pass.extension.extend", liveAccepted: false },
      { id: "license-pass.extension.bulk-extend", liveAccepted: false },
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
