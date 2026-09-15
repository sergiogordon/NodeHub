import test from "node:test";
import assert from "node:assert/strict";
import { createLicensePageWalker, MIN_PAGE_SIZE, PROBE_PAGE_SIZE } from "./license-paging.mjs";
import { MAX_PERFORMANCE_PAGE_SIZE, getAuthenticatedReadContract } from "./read-contracts.mjs";

// The probe is only real if the request contract lets it reach the provider. A
// contract ceiling below the probe makes every scan fall back to 25 rows, which
// reads as a working fix while leaving the Workers subrequest failure exactly
// where it was, so the two numbers are asserted against each other here.
test("the probe page size is accepted by the performance request contract", () => {
  assert.equal(PROBE_PAGE_SIZE, MAX_PERFORMANCE_PAGE_SIZE);
  assert.equal(PROBE_PAGE_SIZE > MIN_PAGE_SIZE, true);
  const contract = getAuthenticatedReadContract("statistics.license-performance");
  const built = contract.buildRequest({ skip: 0, take: PROBE_PAGE_SIZE });
  assert.equal(JSON.parse(built.body).pageLimit, PROBE_PAGE_SIZE);
  assert.equal(JSON.parse(built.body).pageOffset, 0);
  assert.throws(() => contract.buildRequest({ skip: 0, take: MAX_PERFORMANCE_PAGE_SIZE + 1 }), /UPSTREAM_PAGINATION_INVALID/);
  // The other paged routes keep their captured 100-row ceiling.
  assert.throws(() => getAuthenticatedReadContract("rewards.allocations").buildRequest({ skip: 0, take: PROBE_PAGE_SIZE }), /UPSTREAM_PAGINATION_INVALID/);
});

const FLEET_SIZE = 5005;
const fleet = Array.from({ length: FLEET_SIZE }, (_, i) => ({ licenseId: "license-" + i }));

// Drive the walker exactly as both scans do: one probe read, then rounds of at
// most four simultaneous reads at whatever size the probe proved.
async function walkFleet(walker, total) {
  const seen = [];
  const consume = (rows, offset) => {
    assert.equal(rows.length, Math.min(walker.pageSize, total - offset));
    seen.push(...rows);
  };
  consume(await walker.read(0, walker.pageSize), 0);
  for (let offset = walker.pageSize; offset < total; offset += walker.pageSize * 4) {
    const pageSize = walker.pageSize;
    const offsets = Array.from({ length: 4 }, (_, index) => offset + index * pageSize).filter(value => value < total);
    const pages = await Promise.all(offsets.map(value => walker.read(value, pageSize)));
    pages.forEach((rows, index) => consume(rows, offsets[index]));
  }
  return seen;
}

test("a probe the provider honors becomes the size for the whole walk", async () => {
  const requests = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => {
      requests.push([offset, take]);
      return fleet.slice(offset, offset + take);
    },
    ownedSize: FLEET_SIZE,
    log: () => {},
  });
  const seen = await walkFleet(walker, FLEET_SIZE);
  assert.equal(walker.pageSize, PROBE_PAGE_SIZE);
  assert.equal(walker.probeHonored, true);
  assert.equal(walker.probeFellBack, false);
  // 5,005 licenses at 1,000 rows per page is six reads plus the two membership
  // reads, which is the subrequest budget the 25-row walk was blowing.
  assert.equal(requests.length, 6);
  assert.deepEqual([...new Set(requests.map(([, take]) => take))], [PROBE_PAGE_SIZE]);
  assert.deepEqual(requests.map(([offset]) => offset), [0, 1000, 2000, 3000, 4000, 5000]);
  assert.equal(new Set(seen.map(row => row.licenseId)).size, FLEET_SIZE);
});

test("a provider that caps the probe sets the size and never sees a mixed walk", async () => {
  const requests = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => {
      requests.push([offset, take]);
      return fleet.slice(offset, offset + Math.min(take, MIN_PAGE_SIZE));
    },
    ownedSize: FLEET_SIZE,
    log: () => {},
  });
  const seen = await walkFleet(walker, FLEET_SIZE);
  assert.equal(walker.pageSize, MIN_PAGE_SIZE);
  assert.equal(walker.probeHonored, false);
  assert.equal(walker.probeFellBack, false);
  assert.equal(requests.length, 201);
  assert.equal(requests[0][1], PROBE_PAGE_SIZE);
  assert.deepEqual([...new Set(requests.slice(1).map(([, take]) => take))], [MIN_PAGE_SIZE]);
  assert.equal(new Set(seen.map(row => row.licenseId)).size, FLEET_SIZE);
});

test("a rejected probe retries once at the observed size and keeps falling back", async () => {
  const requests = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => {
      requests.push([offset, take]);
      if (requests.length === 1) throw new Error("pageLimit too large");
      return fleet.slice(offset, offset + take);
    },
    ownedSize: FLEET_SIZE,
    log: () => {},
  });
  const seen = await walkFleet(walker, FLEET_SIZE);
  assert.equal(walker.probeFellBack, true);
  assert.equal(walker.pageSize, MIN_PAGE_SIZE);
  assert.equal(walker.probeHonored, false);
  // The refused probe, its retry at 0, then 200 more pages at the observed size.
  assert.deepEqual(requests.slice(0, 2), [[0, PROBE_PAGE_SIZE], [0, MIN_PAGE_SIZE]]);
  assert.equal(requests.length, 1 + Math.ceil(FLEET_SIZE / MIN_PAGE_SIZE));
  assert.deepEqual([...new Set(requests.slice(1).map(([, take]) => take))], [MIN_PAGE_SIZE]);
  assert.equal(new Set(seen.map(row => row.licenseId)).size, FLEET_SIZE);
});

test("a probe and its retry that both fail surface the original error", async () => {
  const outage = new Error("upstream offline");
  let reads = 0;
  const walker = createLicensePageWalker({
    readPage: async () => {
      reads++;
      throw reads === 1 ? outage : new Error("retry refused");
    },
    ownedSize: FLEET_SIZE,
    log: () => assert.fail("an unresolved first page has no size to log"),
  });
  await assert.rejects(walker.read(0, PROBE_PAGE_SIZE), error => error === outage);
  assert.equal(reads, 2);
});

test("a later page failure propagates without a fallback retry", async () => {
  const requests = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => {
      requests.push([offset, take]);
      if (offset > 0) throw new Error("page failed");
      return fleet.slice(offset, offset + take);
    },
    ownedSize: FLEET_SIZE,
    log: () => {},
  });
  assert.equal((await walker.read(0, walker.pageSize)).length, PROBE_PAGE_SIZE);
  await assert.rejects(walker.read(PROBE_PAGE_SIZE, walker.pageSize), /page failed/);
  assert.deepEqual(requests, [[0, PROBE_PAGE_SIZE], [PROBE_PAGE_SIZE, PROBE_PAGE_SIZE]]);
  assert.equal(walker.probeFellBack, false);
});

test("a fleet that fits the probe completes without a second read", async () => {
  const small = fleet.slice(0, 500);
  const requests = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => {
      requests.push(take);
      return small.slice(offset, offset + take);
    },
    ownedSize: small.length,
    log: () => {},
  });
  const seen = await walkFleet(walker, small.length);
  assert.equal(seen.length, 500);
  assert.equal(walker.pageSize, PROBE_PAGE_SIZE);
  assert.equal(walker.probeHonored, true);
  assert.equal(walker.pageSize >= small.length, true);
  assert.deepEqual(requests, [PROBE_PAGE_SIZE]);
});

test("an oversized or empty probe response keeps the caller's coverage check in charge", async () => {
  for (const rows of [fleet.slice(0, PROBE_PAGE_SIZE + 5), []]) {
    const walker = createLicensePageWalker({ readPage: async () => rows, ownedSize: FLEET_SIZE, log: () => {} });
    const page = await walker.read(0, walker.pageSize);
    assert.equal(page.length, rows.length);
    assert.equal(walker.pageSize, PROBE_PAGE_SIZE);
    assert.equal(walker.probeHonored, false);
    assert.equal(walker.probeFellBack, false);
  }
});

test("one log line per scan names the decision and carries no license id", async () => {
  const lines = [];
  const walker = createLicensePageWalker({
    readPage: async (offset, take) => fleet.slice(offset, offset + Math.min(take, MIN_PAGE_SIZE)),
    ownedSize: FLEET_SIZE,
    log: line => lines.push(line),
  });
  await walkFleet(walker, FLEET_SIZE);
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), {
    event: "license_scan_pages",
    source: "statistics.license-performance",
    pageSize: MIN_PAGE_SIZE,
    probeHonored: false,
    probeFellBack: false,
  });
  // The fleet's own size is an account value, so the line names the decision
  // and nothing about the account that made it.
  assert.deepEqual(Object.keys(JSON.parse(lines[0])).sort(), ["event", "pageSize", "probeFellBack", "probeHonored", "source"]);
  assert.equal(/\d{3,}/.test(lines[0]), false);
});
