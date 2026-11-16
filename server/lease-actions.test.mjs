import assert from "node:assert/strict";
import { test } from "node:test";
import { getLeaseWriteCommand, LEASE_WRITE_COMMANDS } from "./lease-actions.mjs";

test("lease mutation inventory is explicit and confirmation-gated with only reviewed commands enabled", () => {
  assert.deepEqual(LEASE_WRITE_COMMANDS.map(command => command.id), [
    "licenses.end-lease",
    "lease.extension.extend",
    "license-pass.extension.extend",
    "license-pass.extension.bulk-extend",
    "lease.extension.request",
    "lease.extension.approve",
    "lease.extension.decline",
    "lease.extension.cancel",
    "licenses.save-settings",
    "licenses.delete-settings",
  ]);
  for (const command of LEASE_WRITE_COMMANDS) {
    assert.equal(command.method, "POST");
    assert.equal(command.confirmationRequired, true);
    assert.equal(command.readbackRequired, true);
    // Direct extension, future lease settings, and single-license revoke are
    // source-reviewed and still gated by the deployment opt-in. Other lease
    // lifecycle commands stay review-only.
    assert.equal(command.liveAccepted, ["licenses.end-lease", "lease.extension.extend", "licenses.save-settings"].includes(command.id));
    assert.ok(command.path.startsWith("/rest/v1/rpc/"));
    assert.ok(command.bodyKeys.length > 0);
    assert.match(command.effect, /unverified/);
    assert.equal(getLeaseWriteCommand(command.id), command);
  }
  assert.equal(getLeaseWriteCommand("unknown-command"), null);
});

test("extension duration bounds match the source-observed provider control", () => {
  for (const id of ["lease.extension.extend", "lease.extension.request"]) {
    assert.deepEqual(getLeaseWriteCommand(id).durationMonths, { min: 1, max: 12 });
  }
});
