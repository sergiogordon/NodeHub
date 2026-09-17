import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";
import { LICENSE_MANAGEMENT_ROUTE, normalizeLicenseManagement, parseLicenseManagementQuery } from "./license-management.mjs";

const session = { subjectId: "account-a", walletAddress: "0x" + "a".repeat(40), accessToken: "test-token" };
const row = { id: "owned-license", alias: "NodeHub test", isBound: true, isLeased: true, ownerWalletAddress: session.walletAddress, leaseFrom: "2026-09-01T00:00:00.000Z", leaseTo: "2027-09-09T00:00:00.000Z" };
const settings = [{ licenseId: row.id, leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true }];
const lease = { startAt: "2026-09-01T00:00:00.000Z", endAt: "2027-09-09T00:00:00.000Z", leaseCode: "sensitive-lease-code", sharePercentage: 40, minUptimePercentage: 70 };

test("license management query is exact and bounded", () => {
  assert.deepEqual(parseLicenseManagementQuery(new URLSearchParams("licenseId=owned-license&page=3")), { licenseId: "owned-license", page: 3 });
  for (const query of ["", "licenseId=owned-license", "page=1&licenseId=owned-license&licenseId=other", "licenseId=owned-license&page=0", "licenseId=owned-license&page=5002", "licenseId=../other&page=1", "licenseId=owned-license&page=1&owner=other"]) {
    assert.throws(() => parseLicenseManagementQuery(new URLSearchParams(query)), error => error.status === 400, query);
  }
});

test("license management reads fresh membership and explicit owner before lease records", async () => {
  const calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async (path, options) => {
    calls.push({ path, options });
    assert.equal(options.accessToken, session.accessToken);
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: row.alias, isBound: true, isLeased: true, attested: true }];
    if (path.endsWith("licenses_get_licenses")) return [row];
    if (path.endsWith("licenses_get_license_settings")) return settings;
    if (path.endsWith("get_lease_id_by_license")) return lease;
    throw new Error("unexpected upstream path");
  }});
  const result = await live.load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.state, "ok");
  assert.equal(result.data.licenseId, row.id);
  assert.equal(result.data.lease.endAt, lease.endAt);
  assert.equal(result.data.settings.leaseDefaultDurationMonths, 12);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-lease-code|test-token|ownerWalletAddress/);
  assert.deepEqual(calls.map(call => call.path.split("/").at(-1)), ["licenses_get_all_ids", "licenses_get_licenses", "licenses_get_license_settings", "get_lease_id_by_license"]);
});

test("license management refuses membership or explicit owner failures before scoped reads", async () => {
  let calls = 0;
  const make = (members, licenseRow) => createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
    calls++;
    if (path.endsWith("licenses_get_all_ids")) return members;
    if (path.endsWith("licenses_get_licenses")) return [licenseRow];
    throw new Error("scoped read must not run");
  }});
  await assert.rejects(make([], row).load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1")), { code: "LICENSE_NOT_AVAILABLE", status: 404 });
  const unowned = { ...row };
  delete unowned.ownerWalletAddress;
  // Missing ownerWalletAddress fails closed at the list subject check before the
  // management-specific LICENSE_OWNER_UNVERIFIED path.
  await assert.rejects(make([{ id: row.id, alias: row.alias, isBound: true, isLeased: true, attested: true }], unowned).load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1")), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
  assert.equal(calls, 3);
});

test("normalization strips lease codes and preserves unavailable detail as null", () => {
  const normalized = normalizeLicenseManagement({ licenseId: row.id, row, settings, lease, observedAt: "2026-09-12T00:00:00.000Z" });
  assert.equal(normalized.lease.leaseCode, undefined);
  assert.equal(normalized.settings.marketplaceOn, true);
  assert.equal(normalized.observedAt, "2026-09-12T00:00:00.000Z");
  assert.equal(normalizeLicenseManagement({ licenseId: row.id, row, settings: undefined, lease: undefined, observedAt: "now" }).lease, null);
});
