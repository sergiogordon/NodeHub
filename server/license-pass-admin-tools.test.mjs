import assert from "node:assert/strict";
import test from "node:test";
import { licensePassAdminToolsEnabledFromEnv } from "./license-pass-admin-tools.mjs";

test("License Pass admin tools are off unless the flag is exactly the string 1", () => {
  assert.equal(licensePassAdminToolsEnabledFromEnv(), false);
  for (const value of [null, "0", "true", "yes", " 1", 1, true]) {
    assert.equal(licensePassAdminToolsEnabledFromEnv({ NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: value }), false);
  }
  assert.equal(licensePassAdminToolsEnabledFromEnv({ NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }), true);
});
