import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";
import { LICENSE_HISTORY_ROUTE, parseLicenseHistoryQuery, normalizeLicenseHistory } from "./license-history.mjs";
import { getLicenseHistory } from "../src/lib/bff-client.ts";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { contents: "export * from './src/lib/uptime-series';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { uptimeGeometry } = compiled.exports;

const params = (id = "owned-license", days = 30) => new URLSearchParams({ licenseId: id, days: String(days) });
const member = { id: "owned-license", alias: "My license", isBound: true, attested: true, isLeased: false };
const row = date => ({ date, uptime: 0.975, sumMicros: 1, allocationCount: 1, buckets: ["private-task-detail"] });

test("license history allows only bounded ranges and a single safe identifier", () => {
  const now = Date.parse("2026-09-12T23:59:59Z");
  assert.deepEqual(parseLicenseHistoryQuery(params(), now), { licenseId: "owned-license", days: 30, startDate: "2026-08-14", endDate: "2026-09-12" });
  for (const days of [1, 7, 30, 90, 365]) assert.equal(parseLicenseHistoryQuery(params("id", days), now).days, days);
  for (const query of ["", "licenseId=", "licenseId=a&licenseId=b", "licenseId=a&days=7&days=30", "licenseId=a&days=99999", "licenseId=a&days=07", "licenseId=a&days=-1", "licenseId=a&owner=b", "licenseId=a&startDate=1900-01-01", "licenseId=..%2Fother", "licenseId=" + "a".repeat(129)]) assert.throws(() => parseLicenseHistoryQuery(new URLSearchParams(query), now), error => error.status === 400, query);
});

test("license history checks current session membership before its selected RPC", async () => {
  const calls = [];
  let members = [member];
  const range = parseLicenseHistoryQuery(params());
  const live = createLiveData({ sessions: { requireSession: async () => ({ subjectId: "account-a", walletAddress: "test-wallet", accessToken: "test-token" }) }, request: async (path, options) => {
    calls.push({ path, options });
    assert.equal(options.accessToken, "test-token");
    if (path.endsWith("licenses_get_all_ids")) return members;
    assert.ok(path.endsWith("statistics_license_daily"));
    assert.deepEqual(options.body, { licenseId: member.id, startDate: range.startDate, endDate: range.endDate });
    return [row(range.endDate)];
  } });
  const result = await live.load(LICENSE_HISTORY_ROUTE, {}, params());
  assert.equal(result.state, "ok");
  assert.deepEqual(result.data.daily, [{ date: range.endDate, uptime: 0.975, amountMicros: "1", allocationCount: 1, buckets: ["private-task-detail"] }]);
  assert.equal(result.data.licenseId, member.id);
  assert.match(JSON.stringify(result), /private-task-detail/);
  assert.doesNotMatch(JSON.stringify(result), /test-token|walletAddress|subjectId/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].path.endsWith("licenses_get_all_ids"));
  members = []; // membership changes are checked again, not cached
  await assert.rejects(live.load(LICENSE_HISTORY_ROUTE, {}, params()), { code: "LICENSE_NOT_AVAILABLE", status: 404 });
  assert.equal(calls.length, 3);
  await assert.rejects(live.load(LICENSE_HISTORY_ROUTE, {}, params("another-license")), { status: 404 });
  assert.equal(calls.filter(c => c.path.endsWith("statistics_license_daily")).length, 1);
  members = null; // captured empty-account SQL aggregate; no membership
  await assert.rejects(live.load(LICENSE_HISTORY_ROUTE, {}, params()), { status: 404 });
  assert.equal(calls.filter(c => c.path.endsWith("statistics_license_daily")).length, 1);
});

test("missing sessions and failed membership never reach license history", async () => {
  let calls = 0;
  const noSession = createLiveData({ sessions: { requireSession: async () => { throw Object.assign(new Error("Sign in"), { status: 401 }); } }, request: async () => { calls++; } });
  await assert.rejects(noSession.load(LICENSE_HISTORY_ROUTE, {}, params()), { status: 401 });
  assert.equal(calls, 0);
  for (const fail of [true, false]) {
    const live = createLiveData({ sessions: { requireSession: async () => ({ accessToken: "test-token" }) }, request: async path => {
      calls++;
      assert.ok(path.endsWith("licenses_get_all_ids"));
      if (fail) throw new Error("Provider unavailable");
      return [{ id: member.id }]; // invalid membership response must not authorize
    } });
    await assert.rejects(live.load(LICENSE_HISTORY_ROUTE, {}, params()));
  }
  assert.equal(calls, 2);
});

test("daily reward rows keep null uptime unknown without losing valid earnings", async () => {
  const sourceRow = { date: new Date().toISOString().slice(0, 10), uptime: null, sumMicros: 59400, allocationCount: 1, buckets: ["proof-of-work"] };
  const live = createLiveData({
    sessions: { requireSession: async () => ({ subjectId: "account-a", walletAddress: "test-wallet", accessToken: "test-token" }) },
    request: async path => path.endsWith("licenses_get_all_ids") ? [member] : [sourceRow],
  });
  const result = await live.load(LICENSE_HISTORY_ROUTE, {}, params("owned-license", 1));
  assert.equal(result.state, "ok");
  assert.deepEqual(result.data.daily, [{ date: sourceRow.date, uptime: null, amountMicros: "59400", allocationCount: 1, buckets: ["proof-of-work"] }]);
  assert.equal(uptimeGeometry(result.data.daily, sourceRow.date, sourceRow.date).points.length, 0);

  const missingUptime = createLiveData({
    sessions: { requireSession: async () => ({ subjectId: "account-a", walletAddress: "test-wallet", accessToken: "test-token" }) },
    request: async path => path.endsWith("licenses_get_all_ids") ? [member] : [{ ...sourceRow, uptime: undefined }],
  });
  await assert.rejects(missingUptime.load(LICENSE_HISTORY_ROUTE, {}, params("owned-license", 1)), { code: "PROVIDER_SCHEMA_INVALID" });
});

test("license history rejects out-of-window, duplicate, invalid, or excess daily rows", () => {
  const range = parseLicenseHistoryQuery(params("id", 7), Date.parse("2026-09-12T12:00Z"));
  assert.deepEqual(normalizeLicenseHistory([], range), []);
  assert.deepEqual(normalizeLicenseHistory([row("2026-09-12"), row("2026-09-06")], range).map(r => r.date), ["2026-09-06", "2026-09-12"]);
  for (const rows of [[row("2026-09-05")], [row("2026-09-13")], [row("2026-09-12"), row("2026-09-12")], [row("2026-02-30")], [row("2026-09-12T00:00:00Z")], Array.from({ length: 8 }, () => row("2026-09-12"))]) assert.throws(() => normalizeLicenseHistory(rows, range), { code: "PROVIDER_HISTORY_INVALID" });
  assert.throws(() => normalizeLicenseHistory([{ ...row("2026-09-12"), buckets: Array.from({ length: 65 }, (_, i) => `task-${i}`) }], range), { code: "PROVIDER_HISTORY_INVALID" });
  assert.throws(() => normalizeLicenseHistory([{ ...row("2026-09-12"), buckets: ["x".repeat(161)] }], range), { code: "PROVIDER_HISTORY_INVALID" });
});

test("history reader uses only the same-origin route and supports cancellation", async () => {
  const controller = new AbortController();
  await getLicenseHistory("id&owner=other", 90, async (url, options) => {
    assert.equal(url, "/api/licenses/history?licenseId=id%26owner%3Dother&days=90");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.cache, "no-store");
    return Response.json({ version: 1, route: LICENSE_HISTORY_ROUTE, state: "ok", data: { daily: [] }, sources: [] });
  }, controller.signal);
  controller.abort();
  await assert.rejects(getLicenseHistory("id", 30, async () => { throw new Error("must not fetch"); }, controller.signal), { name: "AbortError" });
});

test("uptime chart uses fixed percentage axes and breaks across sparse days", () => {
  const result = uptimeGeometry([{ date: "2026-09-01", uptime: 0 }, { date: "2026-09-02", uptime: 1 }, { date: "2026-09-04", uptime: 0.5 }], "2026-09-01", "2026-09-04");
  assert.equal(result.points[0].y, 180);
  assert.equal(result.points[1].y, 30);
  assert.equal(result.points[2].y, 105);
  assert.equal((result.line.match(/M/g) ?? []).length, 2);
  assert.equal((result.line.match(/L/g) ?? []).length, 1);
  assert.equal(result.points[0].x, 85);
  assert.equal(result.points[2].x, 735);
  assert.equal(uptimeGeometry([{ date: "2026-09-01", uptime: 0.5 }], "2026-09-01", "2026-09-01").points[0].x, 410);
  assert.equal(uptimeGeometry([{ date: "2026-09-01", uptime: NaN }], "2026-09-01", "2026-09-01").points.length, 0);
  const nullGap = uptimeGeometry([{ date: "2026-09-01", uptime: 0.5 }, { date: "2026-09-02", uptime: null }, { date: "2026-09-03", uptime: 0.7 }], "2026-09-01", "2026-09-03");
  assert.equal(nullGap.points.length, 2);
  assert.equal((nullGap.line.match(/M/g) ?? []).length, 2);
});
