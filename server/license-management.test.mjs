import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";
import { createLeaseActionPreviews } from "./lease-action-preview.mjs";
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

test("a leased license without a list isLeased flag uses identity, the list term, and embedded defaults", async () => {
  // Shapes captured from the provider client and this license's index row.
  // The list omits isLeased. leaseTo is 2026-12-19T03:32:27Z, which displays
  // as Dec 18, 2026 in US Central. get_lease_id_by_license.endAt is the same
  // clock time one year later. The settings RPC is the portal's empty
  // "no per-license override" array; the defaults ride on the license row.
  const leaseFrom = "2026-02-19T03:32:27.708687+00:00";
  const leaseTo = "2026-12-19T03:32:27.708687+00:00";
  const providerEnd = "2027-12-19T03:32:27.708687+00:00";
  const listRow = {
    id: row.id,
    alias: null,
    ownerWalletAddress: session.walletAddress,
    deviceName: "OPPO A1k",
    isOnline: true,
    leaseUserId: "ulo-user",
    leaseFrom,
    leaseTo,
    leaseSharePercentage: 9,
    leaseMinUptimePercentage: 25,
    settings: { source: "wallet", leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: false },
  };
  const providerLease = { startAt: leaseFrom, endAt: providerEnd, leaseCode: "sensitive-lease-code", sharePercentage: 9, minUptimePercentage: 25 };
  const calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async (path, options) => {
    calls.push(path.split("/").at(-1));
    assert.equal(options.accessToken, session.accessToken);
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: null, isBound: true, isLeased: true, attested: true }];
    if (path.endsWith("licenses_get_licenses")) return [listRow];
    if (path.endsWith("licenses_get_license_settings")) return [];
    if (path.endsWith("get_lease_id_by_license")) return providerLease;
    throw new Error(`unexpected upstream path ${path}`);
  }});
  const result = await live.load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.state, "ok");
  assert.equal(result.data.isLeased, true);
  assert.equal(result.data.isBound, true);
  assert.equal(result.data.lease.startAt, leaseFrom);
  assert.equal(result.data.lease.endAt, leaseTo);
  assert.notEqual(result.data.lease.endAt, providerEnd);
  assert.equal(result.data.lease.sharePercentage, 9);
  assert.equal(result.data.lease.minUptimePercentage, 25);
  assert.equal(result.data.settings.leaseDefaultSharePercentage, 45);
  assert.equal(result.data.settings.marketplaceOn, false);
  assert.equal(result.data.lease.leaseCode, undefined);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-lease-code|ulo-user|test-token/);
  assert.deepEqual(calls, ["licenses_get_all_ids", "licenses_get_licenses", "licenses_get_license_settings", "get_lease_id_by_license"]);

  const now = Date.parse("2026-10-17T03:26:00.000Z");
  const previews = createLeaseActionPreviews({
    now: () => now,
    sessions: { requireSession: async () => session },
    extensionStore: { async createPreview() {} },
    readManagement: async () => result,
  });
  const preview = await previews.run({}, { action: "extend", licenseId: row.id, page: 1, durationMonths: 1 });
  assert.equal(preview.before.leaseEndAt, leaseTo);
  assert.equal(preview.before.isLeased, true);
  assert.equal(preview.proposed.tentativeLeaseEndAt, "2027-01-19T03:32:27.708Z");
  assert.equal(preview.liveAccepted, false);
});

test("empty per-license settings fall back to wallet lease defaults", async () => {
  const bare = { id: row.id, alias: row.alias, ownerWalletAddress: session.walletAddress };
  const calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
    calls.push(path.split("/").at(-1));
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: row.alias, isBound: true, isLeased: false, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [bare];
    if (path.endsWith("licenses_get_license_settings")) return [];
    if (path.endsWith("get_lease_id_by_license")) return null;
    if (path.endsWith("wallet_settings_get")) return [{ walletAddress: session.walletAddress, licenseLeaseDefaultSharePercentage: 50, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 95, licenseMarketplaceOn: false }];
    throw new Error(`unexpected upstream path ${path}`);
  }});
  const result = await live.load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.data.isLeased, false);
  assert.equal(result.data.lease, null);
  assert.deepEqual(result.data.settings, { leaseDefaultSharePercentage: 50, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 95, marketplaceOn: false });
  assert.ok(calls.includes("wallet_settings_get"));
  assert.doesNotMatch(JSON.stringify(result.data), new RegExp(session.walletAddress, "i"));
});

test("normalization strips lease codes and preserves unavailable detail as null", () => {
  const normalized = normalizeLicenseManagement({ licenseId: row.id, row, settings, lease, observedAt: "2026-09-12T00:00:00.000Z" });
  assert.equal(normalized.lease.leaseCode, undefined);
  assert.equal(normalized.lease.endAt, row.leaseTo);
  assert.equal(normalized.settings.marketplaceOn, true);
  assert.equal(normalized.observedAt, "2026-09-12T00:00:00.000Z");
  assert.equal(normalizeLicenseManagement({ licenseId: row.id, row: { id: row.id }, settings: undefined, lease: undefined, observedAt: "now" }).lease, null);
});

test("a failed wallet fallback stays partial instead of reporting empty defaults", async () => {
  const bare = { id: row.id, alias: row.alias, ownerWalletAddress: session.walletAddress, leaseFrom: row.leaseFrom, leaseTo: row.leaseTo };
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: row.alias, isBound: true, isLeased: true, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [bare];
    if (path.endsWith("licenses_get_license_settings")) return [];
    if (path.endsWith("get_lease_id_by_license")) return lease;
    if (path.endsWith("wallet_settings_get")) throw Object.assign(new Error("wallet unavailable"), { status: 503, code: "PROVIDER_READ_FAILED" });
    throw new Error(`unexpected upstream path ${path}`);
  }});
  const result = await live.load(LICENSE_MANAGEMENT_ROUTE, {}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.state, "partial");
  assert.equal(result.data.isLeased, true);
  assert.equal(result.data.lease.endAt, row.leaseTo);
  assert.equal(result.data.settings, null);
  assert.equal(result.sources.find(source => source.id === "licenses.settings").state, "ok");
});
