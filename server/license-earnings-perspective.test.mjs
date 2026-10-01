import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveUloMicros, canEstimateUlo, shareLabel } from "../src/lib/license-share.ts";
import { createLiveData } from "./live-data.mjs";
import { getLicenseOwnerHistory } from "../src/lib/bff-client.ts";
import { readOwnerHistory } from "../src/lib/license-owner-history.ts";

const split = { unoPercentage: 45, uloPercentage: 55, source: "active-lease" };
test("ULO uses the owner/operator ratio, supports fractional splits, and rounds exact micros", () => {
  assert.equal(deriveUloMicros("4500000", split), 5500000n);
  assert.equal(deriveUloMicros("4550000", { ...split, unoPercentage: 45.5, uloPercentage: 54.5 }), 5450000n);
  assert.equal(deriveUloMicros("1", { ...split, unoPercentage: 40, uloPercentage: 60 }), 2n);
  assert.equal(deriveUloMicros("-1", { ...split, unoPercentage: 40, uloPercentage: 60 }), -2n);
  assert.equal(deriveUloMicros("0", split), 0n);
  assert.equal(deriveUloMicros("999999999999999999999999999999999999999999999999999999999999999", { ...split, unoPercentage: 50, uloPercentage: 50 }), 999999999999999999999999999999999999999999999999999999999999999n);
  assert.equal(deriveUloMicros("500", { ...split, unoPercentage: 100, uloPercentage: 0 }), 0n);
});
test("invalid or zero-owner splits and unknown amounts cannot produce estimates", () => {
  for (const distribution of [null, undefined, { ...split, unoPercentage: 0, uloPercentage: 100 }, { ...split, unoPercentage: -1 }, { ...split, uloPercentage: NaN }, { ...split, unoPercentage: Infinity }, { ...split, uloPercentage: 101 }, { ...split, uloPercentage: 45 }]) {
    assert.equal(canEstimateUlo(distribution), false);
    assert.equal(deriveUloMicros("123", distribution), null);
    assert.match(shareLabel("ulo", distribution), /unavailable/);
  }
  for (const amount of [null, undefined, "", "1.5", "NaN", NaN, Number.MAX_SAFE_INTEGER + 1]) assert.equal(deriveUloMicros(amount, split), null);
});

const licenseId = "owned-license";
const wallet = "fixture-owner";
const member = { id: licenseId, alias: "Owned", isBound: true, isLeased: true, attested: true };
const owned = { ...member, ownerWalletAddress: wallet, nodeId: "node", deviceName: "Device", isOnline: true, uptime: 0.8, chainId: 869, inTransit: false, activationStartAt: null, activationEndAt: null, leaseFrom: null, leaseTo: null, validationLastSuccessAt: null, flagged: false, flagReason: null, attestationTier: null };
const allocation = (id, type = "license_owner", amountMicros = 4500000) => ({ id, type, amountMicros, userId: "subject", licenseId, createdAt: "2026-09-30T10:00:00Z", completedAt: "2026-09-30T23:30:00-05:00", availableAt: null });
function adapter(rows, members = [member], tail = []) {
  const calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => ({ walletAddress: wallet, subjectId: "subject", accessToken: "private-token" }) }, request: async (path, options) => {
    calls.push({ path, body: options.body });
    if (path.endsWith("licenses_get_all_ids")) return members;
    if (path.endsWith("licenses_get_licenses")) return [owned];
    assert.ok(path.endsWith("rewards_get_allocations"));
    assert.equal(options.body.licenseId, licenseId);
    assert.equal(options.body.take, 20);
    if (options.body.skip === 0) return rows;
    assert.equal(options.body.skip, rows.length);
    return tail;
  } });
  return { live, calls };
}
const query = new URLSearchParams({ licenseId, days: "7", page: "1" });
const route = "/api/licenses/owner-rewards";
test("owner rewards require fresh owned binding and return only owner incentives", async () => {
  const h = adapter([allocation("owner"), allocation("operator", "license_operator"), allocation("referral", "referral")]);
  const result = await h.live.load(route, {}, query);
  assert.equal(result.data.allocations.length, 1);
  assert.equal(result.data.allocations[0].amountMicros, "4500000");
  assert.equal(result.data.examinedIds.length, 3);
  assert.equal(result.data.nextPage, null);
  assert.doesNotMatch(JSON.stringify(result), /private-token|subject|ownerWalletAddress/);
  const denied = adapter([allocation("owner")], []);
  await assert.rejects(denied.live.load(route, {}, query), { status: 404 });
  assert.equal(denied.calls.length, 1);
});
test("scoped owner reads fail closed on ignored filters, foreign recipients, and oversized pages", async () => {
  for (const rows of [[{ ...allocation("foreign-license"), licenseId: "other" }], [{ ...allocation("foreign-recipient"), userId: "other" }], Array.from({ length: 21 }, (_, i) => allocation(String(i)))]) await assert.rejects(adapter(rows).live.load(route, {}, query));
  for (const raw of ["licenseId=a&owner=b", "licenseId=a&days=07&page=1", "licenseId=a&days=7&page=0", "licenseId=a&days=7&page=1&page=2", "licenseId=a&days=7&page=501", "licenseId=../x&days=7&page=1"]) await assert.rejects(adapter([]).live.load(route, {}, new URLSearchParams(raw)));
});
test("a short owner page verifies the tail and refuses provider page-size clamping", async () => {
  const h = adapter([allocation("owner")]);
  await h.live.load(route, {}, query);
  assert.deepEqual(h.calls.filter(call => call.path.endsWith("rewards_get_allocations")).map(call => call.body.skip), [0, 1]);
  await assert.rejects(adapter([allocation("first")], [member], [allocation("hidden")]).live.load(route, {}, query), { code: "OWNER_REWARDS_PAGINATION_UNAVAILABLE" });
});

function pageData(page, allocations, examinedIds = allocations.map(row => row.id), nextPage = null) {
  return { source: "synthetic-fixture", licenseId, days: 7, startDate: "2026-09-25", endDate: "2026-10-01", page, nextPage, allocations, examinedIds };
}
const clientOwner = { id: "owner", amountMicros: "4500000", completedAt: "2026-09-30T23:30:00-05:00" };
test("owner history uses completedAt UTC and sums only complete pages with a stable head", async () => {
  const head = pageData(1, [clientOwner]);
  const urls = [];
  const result = await getLicenseOwnerHistory(licenseId, 7, async (url, options) => {
    urls.push(url);
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.method, "GET");
    return Response.json({ version: 1, route, state: "ok", data: head, sources: [] });
  });
  assert.equal(urls.length, 2);
  assert.equal(result.data.daily[0].date, "2026-10-01");
  assert.equal(result.data.daily[0].amountMicros, "4500000");
  assert.equal(result.data.daily[0].allocationCount, 1);
});
test("owner history refuses bad attribution, incomplete/drifting pages and undated money", async () => {
  for (const data of [{ ...pageData(1, [clientOwner]), licenseId: "other" }, pageData(1, [{ ...clientOwner, completedAt: null }]), pageData(1, [{ ...clientOwner, completedAt: "2026-02-30T12:00:00Z" }]), pageData(1, [clientOwner, clientOwner]), pageData(1, [clientOwner], ["owner"], 3)]) {
    await assert.rejects(getLicenseOwnerHistory(licenseId, 7, async () => Response.json({ version: 1, route, state: "ok", data, sources: [] })));
  }
  let calls = 0;
  await assert.rejects(getLicenseOwnerHistory(licenseId, 7, async () => Response.json({ version: 1, route, state: "ok", data: pageData(1, [{ ...clientOwner, amountMicros: String(++calls) }]), sources: [] })));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(getLicenseOwnerHistory(licenseId, 7, async () => { throw new Error("must not read"); }, controller.signal), { name: "AbortError" });
});

const envelope = data => ({ version: 1, route, state: "ok", data, sources: [] });
function fullPage(page, owners = true) {
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...clientOwner, id: `${page}-${i}`, amountMicros: "4500000" }));
  return pageData(page, owners ? rows : [], rows.map(row => row.id), page + 1);
}
test("the complete owner walk follows mixed-type pages, exact boundaries and stable head confirmation", async () => {
  const pages = [fullPage(1), fullPage(2, false), pageData(3, [{ ...clientOwner, id: "last" }])];
  const calls = [];
  const result = await readOwnerHistory(licenseId, 7, async page => { calls.push(page); return envelope(pages[page - 1]); });
  assert.deepEqual(calls, [1, 2, 3, 1]);
  assert.equal(result.data.daily[0].amountMicros, "94500000");
  assert.equal(result.data.daily[0].allocationCount, 21);
  const exactCalls = [];
  await readOwnerHistory(licenseId, 7, async page => { exactCalls.push(page); return envelope(page === 1 ? fullPage(1) : pageData(2, [])); });
  assert.deepEqual(exactCalls, [1, 2, 1]);
});
test("partial pages, duplicate boundaries, inconsistent selections and scan limits never yield partial totals", async () => {
  const badPages = [
    { ...pageData(2, [{ ...clientOwner, id: "1-0" }]) },
    { ...pageData(2, [{ ...clientOwner, id: "last" }]), days: 30 },
    { ...pageData(2, [{ ...clientOwner, id: "last" }]), endDate: "2026-10-02" },
    { ...pageData(2, [{ ...clientOwner, id: "last" }]), source: "unknown" },
    { ...pageData(2, [{ ...clientOwner, id: "last", amountMicros: "1.5" }]) },
  ];
  for (const bad of badPages) await assert.rejects(readOwnerHistory(licenseId, 7, async page => envelope(page === 1 ? fullPage(1) : bad)));
  for (const degraded of [{ ...envelope(pageData(1, [clientOwner])), state: "partial" }, { ...envelope(pageData(1, [clientOwner])), sources: [{ id: "rewards.allocations", state: "unavailable" }] }]) await assert.rejects(readOwnerHistory(licenseId, 7, async () => degraded));
  await assert.rejects(readOwnerHistory(licenseId, 7, async page => { if (page === 2) throw new Error("upstream unavailable"); return envelope(fullPage(1)); }), /upstream unavailable/);
  let calls = 0;
  await assert.rejects(readOwnerHistory(licenseId, 7, async page => { calls += 1; return envelope(fullPage(page)); }));
  assert.equal(calls, 500);
});
test("dated amounts outside the selected period are excluded and mid-walk cancellation stops reads", async () => {
  const rows = [{ ...clientOwner, id: "old", completedAt: "2026-09-24" }, { ...clientOwner, id: "future", completedAt: "2026-10-02" }, { ...clientOwner, id: "zero", amountMicros: "0", completedAt: null }];
  const result = await readOwnerHistory(licenseId, 7, async () => envelope(pageData(1, rows)));
  assert.deepEqual(result.data.daily, []);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(readOwnerHistory(licenseId, 7, async () => { calls += 1; controller.abort(); return envelope(fullPage(1)); }, controller.signal), { name: "AbortError" });
  assert.equal(calls, 1);
});
