import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { countEarningLicenses } from "./earning-licenses.mjs";
import { createLiveData } from "./live-data.mjs";

// Every scan emits one page-decision line through console.log. Capture it so
// these suites stay quiet and so the line itself can be asserted here. The swap
// is installed per test rather than at module scope, so a throw before or
// between tests cannot leave console.log replaced for the rest of the run.
const scanLogs = [];
let consoleLog = null;
beforeEach(() => { scanLogs.length = 0; consoleLog = console.log; console.log = line => scanLogs.push(line); });
afterEach(() => { if (consoleLog !== null) console.log = consoleLog; consoleLog = null; });

const rows = Array.from({ length: 205 }, (_, i) => ({ licenseId: "license-" + i, totalCount: 205, ups24hMicros: i % 2 ? 1 : 0, ups7dMicros: i < 150 ? 2 : -1, ups30dMicros: 1 }));
const membership = rows.map(row => ({ id: row.licenseId }));
const setup = changes => ({ readMembership: async () => membership, readPage: async (offset, take) => rows.slice(offset, offset + take), ...changes });

const fleetSize = 5005;
const fleet = Array.from({ length: fleetSize }, (_, i) => ({ licenseId: "license-" + i, totalCount: fleetSize, ups24hMicros: i < 4000 ? 1 : 0, ups7dMicros: i < 2500 ? 1 : 0, ups30dMicros: 1 }));
const fleetMembership = fleet.map(row => ({ id: row.licenseId }));

test("earning counts scan the whole owned fleet, not just the first page", async () => {
  const result = await countEarningLicenses(setup());
  assert.equal(result.last24h, 102); assert.equal(result.last7Days, 150); assert.equal(result.last30Days, 205);
  assert.equal(result.coverage, "complete"); assert.equal(JSON.stringify(result).includes("license-"), false);
});
test("earning counts walk a large fleet at what the provider actually serves", async () => {
  // A provider that honors the probe: 5,005 licenses in six reads instead of
  // the 201 reads — 203 subrequests with membership — that failed the route.
  const honored = [];
  const wide = await countEarningLicenses({ readMembership: async () => fleetMembership, readPage: async (offset, take) => { honored.push(take); return fleet.slice(offset, offset + take); } });
  assert.equal(honored.length, 6);
  assert.deepEqual([...new Set(honored)], [1000]);
  assert.equal(wide.totalLicenses, fleetSize); assert.equal(wide.last24h, 4000); assert.equal(wide.last7Days, 2500); assert.equal(wide.last30Days, fleetSize);

  // The same fleet on a provider that caps the page at its observed 25 rows.
  const capped = [];
  const before = scanLogs.length;
  const result = await countEarningLicenses({ readMembership: async () => fleetMembership, readPage: async (offset, take) => { capped.push(take); return fleet.slice(offset, offset + Math.min(take, 25)); } });
  assert.equal(capped.length, 201);
  assert.equal(capped[0], 1000);
  assert.deepEqual([...new Set(capped.slice(1))], [25]);
  assert.deepEqual(Object.keys(result).sort(), ["basis", "coverage", "fetchedAt", "last24h", "last30Days", "last7Days", "source", "startedAt", "totalLicenses"]);
  assert.equal(result.source, "upstream"); assert.equal(result.coverage, "complete"); assert.equal(result.basis, "positive-net-rewards");
  assert.equal(result.totalLicenses, fleetSize); assert.equal(result.last24h, 4000); assert.equal(result.last7Days, 2500); assert.equal(result.last30Days, fleetSize);
  assert.match(result.startedAt, /^\d{4}-\d{2}-\d{2}T/); assert.match(result.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(JSON.stringify(result).includes("license-"), false);

  // One line per scan, naming the decision and nothing account-specific: the
  // fleet size belongs to the account, so it is not in the line even though
  // this fake fleet is exactly `fleetSize` licenses.
  const lines = scanLogs.slice(before);
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), { event: "license_scan_pages", source: "statistics.license-performance", pageSize: 25, probeHonored: false, probeFellBack: false });
  assert.equal(/license-\d/.test(lines[0]), false);
  assert.equal(lines[0].includes(String(fleetSize)), false);
});
test("earning counts reject incomplete, duplicate, substituted and drifting pages", async () => {
  for (const mutate of [page => page.slice(1), page => [...page, page[0]], page => page.map(row => ({ ...row, licenseId: "foreign" })), page => page.map(row => ({ ...row, licenseId: rows[0].licenseId })), page => page.map(row => ({ ...row, totalCount: 206 })), page => page.map(row => ({ ...row, ups24hMicros: Number.MAX_SAFE_INTEGER + 1 }))]) {
    await assert.rejects(countEarningLicenses(setup({ readPage: async (offset, take) => mutate(rows.slice(offset, offset + take)) })));
  }
  let calls = 0;
  await assert.rejects(countEarningLicenses(setup({ readMembership: async () => ++calls === 1 ? membership : membership.slice(1) })), /FLEET_COVERAGE_UNAVAILABLE/);
});
test("zero-license counts are real zero without a performance request", async () => {
  const result = await countEarningLicenses({ readMembership: async () => [], readPage: async () => assert.fail("No performance read needed") });
  assert.equal(result.totalLicenses, 0); assert.equal(result.last24h, 0);
});
test("scan limits, timeouts and upstream errors fail closed", async () => {
  await assert.rejects(countEarningLicenses(setup({ readMembership: async () => Array.from({ length: 10001 }, (_, i) => ({ id: String(i) })) })), /FLEET_COVERAGE_UNAVAILABLE/);
  await assert.rejects(countEarningLicenses(setup({ readPage: async () => { throw new Error("offline"); } })), /offline/);
  let time = 0;
  await assert.rejects(countEarningLicenses(setup({ now: () => (time += 120001) })), /FLEET_SCAN_TIMEOUT/);
});

test("earning-count adapter authenticates, scopes, coalesces and rechecks sessions", async () => {
  let authenticated = true, reads = 0;
  const session = { subjectId: "test-user", walletAddress: "test-wallet", accessToken: "test-secret" };
  const live = createLiveData({ sessions: { requireSession: async () => {
    if (!authenticated) throw Object.assign(new Error("Sign in"), { status: 401 });
    return session;
  } }, request: async (path, options) => {
    reads++;
    assert.equal(options.accessToken, session.accessToken);
    if (path.endsWith("licenses_get_all_ids")) return null;
    assert.fail("An empty owned inventory needs no other upstream call");
  } });
  const route = "/api/statistics/earning-licenses";
  await assert.rejects(live.load(route, {}, new URLSearchParams("wallet=foreign")), { code: "READ_QUERY_NOT_ALLOWED" });
  assert.equal(reads, 0);
  const [first, second] = await Promise.all([live.load(route, {}), live.load(route, {})]);
  assert.equal(reads, 2); assert.equal(first.data.last7Days, 0); assert.deepEqual(first, second);
  assert.equal(first.data.history.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /test-secret|test-wallet|test-user/);
  authenticated = false;
  await assert.rejects(live.load(route, {}), { status: 401 });
  assert.equal(reads, 2);
});
