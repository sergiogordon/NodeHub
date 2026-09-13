import test from "node:test";
import assert from "node:assert/strict";
import { countEarningLicenses } from "./earning-licenses.mjs";
import { createLiveData } from "./live-data.mjs";

const rows = Array.from({ length: 205 }, (_, i) => ({ licenseId: "license-" + i, totalCount: 205, ups24hMicros: i % 2 ? 1 : 0, ups7dMicros: i < 150 ? 2 : -1, ups30dMicros: 1 }));
const membership = rows.map(row => ({ id: row.licenseId }));
const setup = changes => ({ readMembership: async () => membership, readPage: async (offset, take) => rows.slice(offset, offset + take), ...changes });
test("earning counts scan the whole owned fleet, not just the first page", async () => {
  const result = await countEarningLicenses(setup());
  assert.equal(result.last24h, 102); assert.equal(result.last7Days, 150); assert.equal(result.last30Days, 205);
  assert.equal(result.coverage, "complete"); assert.equal(JSON.stringify(result).includes("license-"), false);
});
test("earning counts reject incomplete, duplicate, substituted and drifting pages", async () => {
  for (const mutate of [page => page.slice(1), page => page.map(row => ({ ...row, licenseId: "foreign" })), page => page.map(row => ({ ...row, licenseId: rows[0].licenseId })), page => page.map(row => ({ ...row, totalCount: 206 })), page => page.map(row => ({ ...row, ups24hMicros: Number.MAX_SAFE_INTEGER + 1 }))]) {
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
