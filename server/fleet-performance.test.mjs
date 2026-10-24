import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { scanFleetPerformance } from "./fleet-performance.mjs";

// Every scan emits one page-decision line through console.log. Capture it so
// these suites stay quiet and so the line itself can be asserted here. The swap
// is installed per test rather than at module scope, so a throw before or
// between tests cannot leave console.log replaced for the rest of the run.
const scanLogs = [];
let consoleLog = null;
beforeEach(() => { scanLogs.length = 0; consoleLog = console.log; console.log = line => scanLogs.push(line); });
afterEach(() => { if (consoleLog !== null) console.log = consoleLog; consoleLog = null; });

const rows = Array.from({ length: 205 }, (_, index) => ({
  licenseId: `license-${index}`,
  nodeId: `node-${index}`,
  alias: index % 2 ? `Alias ${index}` : null,
  leased: index % 3 === 0,
  bound: true,
  flagged: false,
  uptime7d: index % 5 === 0 ? null : 0.9,
  ups24hMicros: index,
  ups7dMicros: index * 2,
  ups30dMicros: index * 3,
  upsAllMicros: index * 4,
  totalCount: 205,
}));
const membership = rows.map(row => ({ id: row.licenseId }));
const setup = changes => ({
  readMembership: async () => membership,
  readPage: async (offset, take) => rows.slice(offset, offset + take),
  ...changes,
});

test("whole-fleet performance scan returns every owned row with safe fields", async () => {
  const result = await scanFleetPerformance(setup());
  assert.equal(result.source, "upstream");
  assert.equal(result.coverage, "complete");
  assert.equal(result.totalLicenses, 205);
  assert.equal(result.rows.length, 205);
  assert.deepEqual(result.rows[0], {
    licenseId: "license-0", nodeId: "node-0", alias: null, leased: true, bound: true,
    flagged: false, uptime7d: null, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0,
    groups: null,
  });
  assert.doesNotMatch(JSON.stringify(result), /totalCount/);
});

test("integer-string micros and a 0-1 uptime string stay on the row", async () => {
  const fleet = [{
    licenseId: "license-0", nodeId: "node-0", alias: null, leased: true, bound: true, flagged: false,
    uptime7d: "0.989", ups24hMicros: "0", ups7dMicros: "1500000", ups30dMicros: "0", upsAllMicros: "9007199254740993", totalCount: 1,
  }];
  const result = await scanFleetPerformance({
    readMembership: async () => [{ id: "license-0" }],
    readPage: async () => fleet,
  });
  assert.equal(result.rows[0].uptime7d, 0.989);
  assert.equal(result.rows[0].ups24hMicros, 0);
  assert.equal(result.rows[0].ups7dMicros, 1500000);
  assert.equal(result.rows[0].upsAllMicros, "9007199254740993");
});

test("whole-fleet performance scan walks a large fleet at what the provider serves", async () => {
  const fleetSize = 5005;
  const fleet = Array.from({ length: fleetSize }, (_, index) => ({
    licenseId: `license-${index}`, nodeId: `node-${index}`, alias: null, leased: false, bound: true, flagged: false,
    uptime7d: 0.5, ups24hMicros: index, ups7dMicros: index, ups30dMicros: index, upsAllMicros: index, totalCount: fleetSize,
  }));
  const fleetMembership = fleet.map(row => ({ id: row.licenseId }));
  const requests = [];
  const before = scanLogs.length;
  const result = await scanFleetPerformance({
    readMembership: async () => fleetMembership,
    readPage: async (offset, take) => {
      requests.push(take);
      return fleet.slice(offset, offset + Math.min(take, 25));
    },
  });
  // 5,005 licenses at the provider's observed 25 rows per page is 201 reads,
  // the walk the old fixed-size scan could not finish inside a Worker.
  assert.equal(requests.length, 201);
  assert.equal(requests[0], 1000);
  assert.deepEqual([...new Set(requests.slice(1))], [25]);
  assert.equal(result.source, "upstream"); assert.equal(result.coverage, "complete"); assert.equal(result.totalLicenses, fleetSize);
  assert.deepEqual(result.metadataCoverage, { groups: "partial", code: "METADATA_UNAVAILABLE" });
  assert.equal(result.rows.length, fleetSize);
  assert.deepEqual(result.rows.at(-1), { licenseId: "license-5004", nodeId: "node-5004", alias: null, leased: false, bound: true, flagged: false, uptime7d: 0.5, ups24hMicros: 5004, ups7dMicros: 5004, ups30dMicros: 5004, upsAllMicros: 5004, groups: null });
  assert.equal(JSON.stringify(result).includes("totalCount"), false);
  const lines = scanLogs.slice(before);
  assert.equal(lines.length, 1);
  // The fleet's own size is an account value, so the line names the decision
  // and not how many licenses the account owns.
  assert.deepEqual(JSON.parse(lines[0]), { event: "license_scan_pages", source: "statistics.license-performance", pageSize: 25, probeHonored: false, probeFellBack: false });
  assert.equal(lines[0].includes(String(fleetSize)), false);
});

test("whole-fleet performance scan fails closed for incomplete or substituted pages", async () => {
  for (const mutate of [
    page => page.slice(1),
    page => [...page, page[0]],
    page => page.map(row => ({ ...row, licenseId: "foreign" })),
    page => page.map(row => ({ ...row, licenseId: rows[0].licenseId })),
    page => page.map(row => ({ ...row, totalCount: 206 })),
    page => page.map(row => ({ ...row, uptime7d: 1.1 })),
  ]) {
    await assert.rejects(scanFleetPerformance(setup({ readPage: async (offset, take) => mutate(rows.slice(offset, offset + take)) })), /FLEET_COVERAGE_UNAVAILABLE|PROVIDER_SCHEMA_INVALID/);
  }
  let calls = 0;
  await assert.rejects(scanFleetPerformance(setup({ readMembership: async () => ++calls === 1 ? membership : membership.slice(1) })), /FLEET_COVERAGE_UNAVAILABLE/);
});

test("empty ownership returns a complete empty scan without a performance read", async () => {
  const result = await scanFleetPerformance({ readMembership: async () => [], readPage: async () => assert.fail("unexpected performance read") });
  assert.equal(result.totalLicenses, 0);
  assert.deepEqual(result.rows, []);
});

test("performance rows reduce provider group membership to stable references", async () => {
  const grouped = [{
    ...rows[0],
    totalCount: 1,
    groups: [
      // The provider's group entries are not a captured schema, so a real entry
      // may carry nested license rows, owner columns, and unrelated keys. None
      // of that may survive the projection.
      {
        id: "group-1",
        name: "Primary nodes",
        licenseCount: 12,
        licenseIds: ["private-license"],
        licenses: [{ id: "private-license", ownerWalletAddress: "0x" + "b".repeat(40) }],
        createdAt: "2026-09-01T00:00:00.000Z",
      },
      { id: "group-2", name: "Backup", count: 3, unexpected: { nested: true } },
      { name: "Name only" },
    ],
  }];
  const result = await scanFleetPerformance({
    readMembership: async () => grouped.map(row => ({ id: row.licenseId })),
    readPage: async (offset, take) => grouped.slice(offset, offset + take),
  });
  assert.deepEqual(result.rows[0].groups, [
    { id: "group-1", name: "Primary nodes", licenseCount: 12 },
    { id: "group-2", name: "Backup", licenseCount: 3 },
    { id: null, name: "Name only", licenseCount: null },
  ]);
  assert.equal(JSON.stringify(result).includes("private-license"), false);
  assert.equal(JSON.stringify(result).includes("ownerWalletAddress"), false);
  assert.equal(JSON.stringify(result).includes("unexpected"), false);
});

test("an empty group list stays empty while a row without the column stays unavailable", async () => {
  const empty = { ...rows[0], licenseId: "license-empty", totalCount: 2, groups: [] };
  const unavailable = { ...rows[0], licenseId: "license-unavailable", totalCount: 2 };
  delete unavailable.groups;
  const result = await scanFleetPerformance({
    readMembership: async () => [empty, unavailable].map(row => ({ id: row.licenseId })),
    readPage: async (offset, take) => [empty, unavailable].slice(offset, offset + take),
  });
  assert.deepEqual(result.rows[0].groups, []);
  // No membership is invented for the row the provider did not describe.
  assert.equal(result.rows[1].groups, null);
  assert.deepEqual(result.metadataCoverage, { groups: "partial", code: "METADATA_UNAVAILABLE" });
});

test("malformed or unbounded optional group metadata stays unavailable", async () => {
  for (const groups of [
    "group-1",
    [null],
    [{ id: 5, name: "Numeric id" }],
    [{ id: "group-1", name: "Negative count", licenseCount: -1 }],
    [{ id: "group-1", name: "Fractional count", licenseCount: 1.5 }],
    [{ licenseCount: 3 }],
    Array.from({ length: 129 }, (_, index) => ({ id: `group-${index}` })),
  ]) {
    const result = await scanFleetPerformance(setup({ readPage: async (offset, take) => rows.slice(offset, offset + take).map(row => ({ ...row, groups })) }));
    assert.equal(result.rows[0].groups, null);
    assert.deepEqual(result.metadataCoverage, { groups: "partial", code: groups === null || groups === undefined ? "METADATA_UNAVAILABLE" : "PROVIDER_SCHEMA_INVALID" });
  }
});

test("whole-fleet performance scan is bounded", async () => {
  await assert.rejects(scanFleetPerformance({ readMembership: async () => Array.from({ length: 10001 }, (_, index) => ({ id: String(index) })), readPage: async () => [] }), /FLEET_COVERAGE_UNAVAILABLE/);
  let time = 0;
  await assert.rejects(scanFleetPerformance(setup({ now: () => (time += 120001) })), /FLEET_SCAN_TIMEOUT/);
});
