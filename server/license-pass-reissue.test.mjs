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

test("reissue end confirmation needs two null reads, owned explicit false and elapsed time", async () => {
  const { confirmReissueEndReadback } = await import("./license-pass-reissue.mjs");
  let time = 100000, reads = 0, waits = 0;
  const inputs = {
    licenseId: "synthetic-license", ownerWalletAddress: "synthetic-owner", now: () => time,
    readLease: async () => { reads++; return null; },
    readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "SYNTHETIC-OWNER", isBound: false, isLeased: false, leaseState: "not_leased", leaseTo: "2026-01-01T00:00:00.000Z" }),
    sleep: async ms => { waits++; time += ms; },
  };
  assert.equal(await confirmReissueEndReadback(inputs), true);
  assert.equal(reads, 2);
  assert.equal(waits, 1);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => undefined }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "synthetic-owner", isLeased: false }) }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "other", isLeased: false, isBound: false }) }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, sleep: async () => {} }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, delayMs: 29999 }), false);
  let count = 0;
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => ++count === 1 ? null : {} }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => { throw new Error("synthetic"); } }), false);
});
