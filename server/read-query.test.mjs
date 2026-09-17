import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { parseReadQuery, pageMetadata, PAGED_READS } from "./read-query.mjs";
import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { createLiveData } from "./live-data.mjs";

test("account pagination accepts only a single bounded positive page", () => {
  for (const path of Object.keys(PAGED_READS)) {
    assert.equal(parseReadQuery(path).page, 1);
    assert.equal(parseReadQuery(path, new URLSearchParams("page=2")).offset, PAGED_READS[path].pageSize);
    for (const query of ["page=0", "page=-1", "page=1.5", "page=01", "page=1e2", "page=", "page=999999", "page=1&page=2", "page=2&owner=other", "page=1&take=100000", "url=https://other.example", "role=admin", "sort=other"]) {
      assert.throws(() => parseReadQuery(path, new URLSearchParams(query)), error => error.status === 400, path + query);
    }
  }
  assert.throws(() => parseReadQuery("/api/dashboard/summary", new URLSearchParams("page=2")), /READ_QUERY_NOT_ALLOWED/);
});

test("pagination reproduces captured upstream bodies without broadening scope", () => {
  const body = (id, options) => JSON.parse(AUTHENTICATED_READ_CONTRACTS[id].buildRequest(options).body);
  assert.deepEqual(body("licenses.list", { skip: 20, take: 20 }), { role: "uno", page: 2, pageSize: 20, enabled: true, skip: 20, take: 20 });
  assert.deepEqual(body("statistics.license-performance", { skip: 25, take: 25 }), { sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: 25, pageOffset: 25 });
  for (const id of ["rewards.withdrawals", "rewards.allocations"]) assert.deepEqual(body(id, { skip: 40, take: 20 }), { skip: 40, take: 20 });
  assert.deepEqual(body("rewards.pending-allocations", { skip: 40, take: 20 }), { skip: 40, take: 20, isCompleted: false });
  for (const id of ["licenses.list", "statistics.license-performance", "rewards.withdrawals"]) assert.throws(() => body(id, { skip: -1, take: 20 }), /PAGINATION_INVALID/);
});

test("page metadata never invents a zero total or a successful empty response", () => {
  const q = parseReadQuery("/api/licenses", new URLSearchParams("page=2"));
  assert.deepEqual(pageMetadata(q, undefined), { page: 2, pageSize: 20, returnedCount: null, totalCount: null, nextPage: null, unavailable: true });
  assert.deepEqual(pageMetadata(q, []), { page: 2, pageSize: 20, returnedCount: 0, totalCount: null, nextPage: null, unavailable: false });
  assert.equal(pageMetadata(q, Array.from({ length: 20 }, () => ({}))).nextPage, 3);
  assert.equal(pageMetadata(q, Array.from({ length: 20 }, () => ({ totalCount: 40 }))).nextPage, null);
  assert.equal(pageMetadata(q, [{ totalCount: 50 }, { totalCount: 40 }]).totalCount, null);
  assert.equal(pageMetadata(q, [{ totalCount: -1 }]).totalCount, null);
});

test("live adapter pages only the selected list and marks failed sources unavailable", async () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)));
  const calls = [];
  let failList = false;
  const live = createLiveData({ sessions: { requireSession: async () => ({ subjectId: "test-subject", walletAddress: "test-owner", accessToken: "test-token" }) }, request: async (path, options) => {
    calls.push({ path, ...options });
    if (path.includes("license_groups")) return [];
    if (path.includes("licenses_get_licenses")) { if (failList) throw new Error("upstream unavailable"); return [{ id: "test-license", alias: "Account record", totalCount: 21, ownerWalletAddress: "test-owner" }]; }
    if (path.includes("activation_credits")) return 0;
    if (path.includes("all_ids")) return [];
    if (path.includes("uno_licenses_summary")) return fixture.licenses.summary;
    throw new Error("unexpected path");
  } });
  const page = await live.load("/api/licenses", {}, new URLSearchParams("page=2"));
  assert.equal(page.state, "ok");
  assert.equal(page.data.pagination.page, 2);
  assert.equal(page.data.pagination.totalCount, 21);
  assert.equal(page.data.pagination.nextPage, null);
  const paged = calls.find(c => c.path.includes("licenses_get_licenses"));
  assert.deepEqual(paged.body, { role: "uno", page: 2, pageSize: 20, enabled: true, skip: 20, take: 20 });
  assert.ok(calls.filter(c => c !== paged).every(c => JSON.stringify(c.body) === "{}"));
  assert.ok(calls.every(c => c.accessToken === "test-token"));
  failList = true;
  const partial = await live.load("/api/licenses", {}, new URLSearchParams("page=2"));
  assert.equal(partial.state, "partial");
  assert.equal(partial.data.pagination.unavailable, true);
  assert.equal(partial.data.pagination.returnedCount, null);
  assert.equal(partial.sources.find(s => s.id === "licenses.list").state, "error");
  const before = calls.length;
  await assert.rejects(live.load("/api/licenses", {}, new URLSearchParams("page=2&owner=other")), { status: 400 });
  assert.equal(calls.length, before);
});
