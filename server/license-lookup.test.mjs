import assert from "node:assert/strict";
import { test } from "node:test";
import { createLicenseLookup, supportsDirectLookup } from "./license-lookup.mjs";
import { parseLicenseDirectoryQuery } from "./license-directory.mjs";
import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { createLiveData } from "./live-data.mjs";

const session = { tenantId: "tenant-a", subjectId: "subject-a", walletAddress: "0x" + "a".repeat(40), accessToken: "fixture-only" };
const row = { id: "owned-license", alias: "Alpha", ownerWalletAddress: session.walletAddress, isLeased: true, totalCount: 5005 };
const params = value => new URLSearchParams(value);
const projectLicense = value => ({ id: value.id, alias: value.alias, isLeased: value.isLeased });

test("interactive lookup requests one bounded page rather than the full fleet", async () => {
  const calls = [];
  const lookup = createLicenseLookup({ projectLicense, readPage: async (...args) => { calls.push(args); return [row]; } });
  const result = await lookup.search(session, params("q=Alpha&leasedOnly=true&pageSize=100"));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], { offset: 0, pageSize: 20, search: "alpha", isLeased: true });
  assert.equal(result.pagination.totalCount, 5005);
  assert.equal(result.pagination.nextPage, 2);
  assert.equal(result.coverage.strategy, "provider-query");
  assert.equal(result.counts.bound, null);
  assert.equal(result.licenses[0].ownerWalletAddress, undefined);
});

test("concurrent identical searches share a request, but tenants do not", async () => {
  let calls = 0;
  const lookup = createLicenseLookup({ projectLicense, readPage: async () => { calls++; return [row]; } });
  await Promise.all(Array.from({ length: 6 }, () => lookup.search(session, params("q=Alpha"))));
  assert.equal(calls, 1);
  await lookup.search({ ...session, tenantId: "tenant-b" }, params("q=Alpha"));
  assert.equal(calls, 2);
});

test("cache expiry and explicit invalidation force fresh reads", async () => {
  let now = 0, calls = 0;
  const lookup = createLicenseLookup({ projectLicense, now: () => now, ttlMs: 100, readPage: async () => { calls++; return [row]; } });
  await lookup.search(session, params("q=Alpha"));
  now = 101;
  await lookup.search(session, params("q=Alpha"));
  lookup.invalidate(session);
  await lookup.search(session, params("q=Alpha"));
  assert.equal(calls, 3);
});

test("failed lookups are not cached", async () => {
  let calls = 0;
  const lookup = createLicenseLookup({ projectLicense, readPage: async () => { if (++calls === 1) throw new Error("offline"); return [row]; } });
  await assert.rejects(lookup.search(session, params("q=Alpha")), /offline/);
  await lookup.search(session, params("q=Alpha"));
  assert.equal(calls, 2);
});

test("malformed, duplicate, and inconsistent pages fail closed", async () => {
  for (const rows of [null, [row, row], [row, { ...row, id: "other", totalCount: 2 }], Array.from({ length: 21 }, (_, i) => ({ ...row, id: String(i) }))]) {
    const lookup = createLicenseLookup({ projectLicense, readPage: async () => rows });
    await assert.rejects(lookup.search(session, params("q=Alpha")), { code: "LICENSE_DIRECTORY_PAGE_INVALID" });
  }
});

test("empty first page is a known zero; an unknown total stays unknown", async () => {
  const empty = createLicenseLookup({ projectLicense, readPage: async () => [] });
  assert.equal((await empty.search(session, params("q=Alpha"))).pagination.totalCount, 0);
  const { totalCount: _total, ...withoutTotal } = row;
  const unknown = createLicenseLookup({ projectLicense, readPage: async () => [withoutTotal] });
  assert.equal((await unknown.search(session, params("q=Alpha"))).pagination.totalCount, null);
});

test("advanced inventory filters stay on the existing directory path", () => {
  for (const query of ["", "q=Alpha&status=flagged", "q=Alpha&attestedOnly=true", "q=Alpha&onlineOnly=true", "q=Alpha&inTransitOnly=true"]) {
    assert.equal(supportsDirectLookup(parseLicenseDirectoryQuery(params(query))), false);
  }
  for (const query of ["q=Alpha", "q=Alpha&status=leased", "q=Alpha&status=bound"]) {
    assert.equal(supportsDirectLookup(parseLicenseDirectoryQuery(params(query))), true);
  }
});

test("request builder preserves exact bounded filter and single-license shapes", () => {
  const build = args => JSON.parse(AUTHENTICATED_READ_CONTRACTS["licenses.list"].buildRequest(args).body);
  assert.deepEqual(build({ licenseId: row.id }), { role: "uno", licenseId: row.id, skip: 0, take: 1 });
  assert.deepEqual(build({ skip: 20, take: 20, search: "Alpha", isLeased: true }), { role: "uno", page: 2, pageSize: 20, enabled: true, skip: 20, take: 20, search: "Alpha", isLeased: true });
  assert.throws(() => build({ search: "x".repeat(121) }), /UPSTREAM_SEARCH_INVALID/);
  assert.throws(() => build({ licenseId: "../other" }), /UPSTREAM_LICENSE_SELECTOR_INVALID/);
  assert.throws(() => build({ isBound: "yes" }), /UPSTREAM_FILTER_INVALID/);
});

test("selected license is resolved by ID regardless of its old inventory page", async () => {
  const calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async (path, options) => {
    calls.push({ path, body: options.body });
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: "Alpha", isBound: true, isLeased: true, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [row];
    throw new Error("Unexpected provider request");
  } });
  assert.deepEqual(await live.readOwnedLicense(session, { licenseId: row.id, page: 99 }), { id: row.id, alias: "Alpha" });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, { role: "uno", licenseId: row.id, skip: 0, take: 1 });
  await assert.rejects(live.readOwnedLicense(session, { licenseId: "not-owned", page: 1 }), { code: "LICENSE_NOT_AVAILABLE" });
  assert.equal(calls.length, 3, "membership failure must not request another license");
});
