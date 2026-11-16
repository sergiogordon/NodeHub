import assert from "node:assert/strict";
import test from "node:test";
import { licensePassReissueEnabledFromEnv } from "./license-pass-reissue.mjs";

test("reissue flag is off unless exactly the string 1", () => {
  assert.equal(licensePassReissueEnabledFromEnv(), false);
  for (const value of [null, "0", "true", "yes", " 1", 1, true]) {
    assert.equal(licensePassReissueEnabledFromEnv({ NODEHUB_LICENSE_PASS_REISSUE_ENABLED: value }), false);
  }
  assert.equal(licensePassReissueEnabledFromEnv({ NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1" }), true);
});

test("resume attribution checks dispatch time, terms and lease duration", async () => {
  const { attributeIssuedLeaseReadback } = await import("./license-pass-provider.mjs");
  const terms = { sharePercentage: 45, minUptimePercentage: 30, durationMonths: 2 };
  const value = { licenseId: "synthetic-license", leaseCode: "synthetic-code", startAt: "2026-01-15T00:00:00.000Z", endAt: "2026-03-15T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 30 };
  const inputs = { value, licenseId: "synthetic-license", terms, createDispatchedAt: "2026-01-15T00:00:00.000Z" };
  assert.equal(attributeIssuedLeaseReadback(inputs).startAt, value.startAt);
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, createDispatchedAt: "2026-01-15T00:00:06.000Z" }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, value: { ...value, sharePercentage: 44 } }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, value: { ...value, endAt: "2026-04-15T00:00:00.000Z" } }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, createDispatchedAt: null }));
});
