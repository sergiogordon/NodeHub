import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";
import { LICENSE_CATALOG_TTL_MS, LICENSE_INDEX_PROGRESS_POLL_MS, LICENSE_INVENTORY_ROUTE, LICENSE_INDEX_PROGRESS_ROUTE } from "./license-directory.mjs";
import { createInMemoryLicensePassStore, createLicensePass } from "./license-pass.mjs";
import { APP_READ_ROUTES } from "./route-registry.mjs";
import { ProviderError } from "./provider-http.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { createD1LicenseIndexStore } from "./storage/d1-license-index-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)));

const ownerA = { subjectId: "subject-a", walletAddress: "owner-a", accessToken: "token-a" };
const ownerB = { subjectId: "subject-b", walletAddress: "owner-b", accessToken: "token-b" };

// One hundred and twenty rows is four provider pages at the captured 20-row
// boundary and comfortably more than the single page a `?page=` read returns, so
// the assertions below can tell a complete snapshot apart from a page.
const FLEET = 120;
function rowsFor(wallet, count = FLEET) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${wallet}-license-${String(index).padStart(3, "0")}`,
    alias: `${wallet} node ${String(index).padStart(3, "0")}`,
    nodeId: `${wallet}-node-${index}`,
    deviceName: index % 2 ? "Pixel 8" : "Galaxy A10",
    isBound: index % 3 === 0,
    isLeased: index % 2 === 0,
    flagged: index % 97 === 0,
    attested: index % 5 === 0,
    ownerWalletAddress: wallet,
    totalCount: count,
  }));
}

/**
 * The live route over a stubbed provider transport. Every read the route makes is
 * recorded, so a test can tell a snapshot that reused the account index from one
 * that walked the provider again.
 */
function memoryIndexStore() {
  const rows = new Map();
  return {
    rows,
    async load(accountId) {
      const row = rows.get(accountId);
      return row ? { state: { ...row.state }, records: [...row.records] } : null;
    },
    append(accountId, { records, pageSize = null, providerTotal = null, startedAt = null, updatedAt = null }) {
      const row = rows.get(accountId) ?? { state: null, records: [] };
      row.records.push(...records);
      row.state = { accountId, nextOffset: row.records.length, pageSize, providerTotal, indexedCount: row.records.length, complete: false, startedAt, indexedAt: null, updatedAt };
      rows.set(accountId, row);
      return { ...row.state };
    },
    complete(accountId, { indexedAt = null, updatedAt = null } = {}) {
      const row = rows.get(accountId);
      row.state = { ...row.state, complete: true, indexedAt, updatedAt };
      return { ...row.state };
    },
    reset(accountId) {
      rows.delete(accountId);
    },
  };
}

function harness({ listRows = true, licenseIndexStore = null, session = ownerA, rowsA = rowsFor("owner-a") } = {}) {
  const calls = [];
  const state = { session, failSummary: false, failGroups: false, flipOnListRead: false, blockList: false, listPageCap: null };
  const datasets = { "token-a": rowsA, "token-b": rowsFor("owner-b") };
  const live = createLiveData({
    sessions: { requireSession: async () => state.session },
    licenseIndexStore,
    request: async (path, options = {}) => {
      const rows = datasets[options.accessToken] ?? [];
      calls.push({ path, body: options.body, wallet: options.accessToken });
      if (path.includes("license_groups")) {
        if (state.failGroups) throw new ProviderError("PROVIDER_READ_FAILED", 503);
        return [{ id: `${options.accessToken}-group-1`, name: "Synthetic group", licenseCount: rows.length, licenseIds: rows.map(row => row.id), licenses: [], createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" }];
      }
      if (path.includes("licenses_get_licenses")) {
        if (!listRows || state.blockList) throw new ProviderError("PROVIDER_READ_FAILED", 503);
        if (state.flipOnListRead) {
          state.flipOnListRead = false;
          state.session = ownerB;
        }
        const { skip = 0, take = 20 } = options.body ?? {};
        const capped = Number.isSafeInteger(state.listPageCap) ? Math.min(take, state.listPageCap) : take;
        return rows.slice(skip, skip + capped);
      }
      if (path.includes("activation_credits")) return 4;
      if (path.includes("wallet_settings_get")) return [{
        walletAddress: options.accessToken === "token-b" ? ownerB.walletAddress : (rows[0]?.ownerWalletAddress ?? ownerA.walletAddress),
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      }];
      if (path.includes("all_ids")) return rows.map(({ id, alias, isBound, isLeased, attested }) => ({ id, alias, isBound, isLeased, attested }));
      if (path.includes("uno_licenses_summary")) {
        if (state.failSummary) throw new Error("upstream unavailable");
        return fixture.licenses.summary;
      }
      throw new Error(`unexpected path ${path}`);
    },
  });
  return { live, calls, state, datasets, listReads: () => calls.filter(call => call.path.includes("licenses_get_licenses")).length };
}

test("the inventory route is registered with the sources its envelope names", () => {
  assert.equal(LICENSE_INVENTORY_ROUTE, "/api/licenses/inventory");
  assert.deepEqual(APP_READ_ROUTES[LICENSE_INVENTORY_ROUTE].sources, ["licenses.activation-credits", "licenses.groups", "licenses.ids", "licenses.list", "licenses.uno-summary"]);
});

test("compact progress resumes enrichment without downloading rows or reading companion sources", async () => {
  const { live, calls } = harness({ licenseIndexStore: memoryIndexStore() });
  const seeded = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(seeded.data.coverage.detailsComplete, false);
  calls.length = 0;
  const pending = [];
  const progress = await live.load(LICENSE_INDEX_PROGRESS_ROUTE, {}, new URLSearchParams(), { background: work => pending.push(work) });
  assert.equal(progress.data.phase, "indexing");
  assert.equal(progress.data.providerTotal, FLEET);
  assert.equal(progress.data.pollAfterMs, LICENSE_INDEX_PROGRESS_POLL_MS);
  assert.ok(LICENSE_INDEX_PROGRESS_POLL_MS >= 2_000);
  assert.equal("licenses" in progress.data, false);
  assert.ok(JSON.stringify(progress.data).length < 300);
  assert.equal(progress.state, "partial");
  await Promise.all(pending);
  const complete = await live.load(LICENSE_INDEX_PROGRESS_ROUTE, {}, new URLSearchParams());
  assert.equal(complete.data.phase, "ready");
  assert.equal(complete.data.indexedCount, FLEET);
  assert.equal(complete.data.detailsComplete, true);
  assert.equal(complete.data.pollAfterMs, null);
  assert.ok(calls.every(call => /licenses_get_licenses|all_ids/.test(call.path)));
});

test("progress rejects unexpected queries before accessing the provider", async () => {
  const { live, calls } = harness({ licenseIndexStore: memoryIndexStore() });
  await assert.rejects(live.load(LICENSE_INDEX_PROGRESS_ROUTE, {}, new URLSearchParams({ refresh: "1" })), { code: "LICENSE_DIRECTORY_QUERY_INVALID" });
  assert.equal(calls.length, 0);
});

test("progress revalidates session ownership before returning account state", async () => {
  const { live, state } = harness();
  state.flipOnListRead = true;
  await assert.rejects(live.load(LICENSE_INDEX_PROGRESS_ROUTE, {}, new URLSearchParams()), { code: "UPSTREAM_SUBJECT_MISMATCH" });
});

test("the browser inventory reader delegates catalog construction to the backend", () => {
  const inventoryReader = readFileSync(new URL("../src/lib/license-directory-search.ts", import.meta.url), "utf8");
  const bffClient = readFileSync(new URL("../src/lib/bff-client.ts", import.meta.url), "utf8");
  for (const source of [inventoryReader, bffClient]) {
    assert.doesNotMatch(source, /readLicenseInventoryBatchPage|walkLicenseInventoryBatches|\/api\/licenses\/inventory\/batch/);
  }
  assert.match(inventoryReader, /INDEX_PROGRESS_POLL_FLOOR_MS = 2_000/);
  assert.doesNotMatch(inventoryReader, /pollAfterMs = 0/);
});

test("the live inventory route answers the whole account, not one provider page", async () => {
  const { live } = harness();
  const result = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(result.state, "ok");
  assert.equal(result.data.source, "upstream");
  assert.equal(result.data.licenses.length, FLEET);
  assert.equal(new Set(result.data.licenses.map(record => record.id)).size, FLEET);
  assert.equal(result.data.providerTotal, FLEET);
  assert.equal(result.data.coverage.state, "complete");
  assert.equal(result.data.coverage.indexedCount, FLEET);
  assert.equal(result.data.coverage.providerTotal, FLEET);
  // The top-level totals are the ones the client's progress copy reads, and they
  // are the coverage's own values rather than a second opinion about them.
  assert.equal(result.data.indexedAt, result.data.coverage.indexedAt);
  assert.equal(typeof result.data.indexedAt, "string");
  assert.deepEqual(result.data.counts, { all: FLEET, reporting: 0, leased: 60, bound: 40, flagged: 2, transit: 0 });
  assert.equal(result.data.activationCredits, 4);
  assert.deepEqual(result.data.summary, fixture.licenses.summary[0]);
  assert.equal(result.data.groups.length, 1);
  assert.equal(result.data.groups[0].licenseCount, FLEET);
  assert.ok(result.data.licenses.every(record => record.id.startsWith("owner-a-")));
  assert.deepEqual(result.sources.map(source => source.id), APP_READ_ROUTES[LICENSE_INVENTORY_ROUTE].sources);
  assert.deepEqual(result.sources.map(source => source.state), ["ok", "ok", "ok", "ok", "ok"]);
});

test("interactive directory searches reuse a ready account catalog without another provider lookup", async () => {
  const { live, calls, state } = harness();
  await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  calls.length = 0;
  const found = await live.load("/api/licenses/search", {}, new URLSearchParams({ q: "node 119" }));
  assert.equal(found.data.licenses.length, 1);
  assert.equal(found.data.licenses[0].id, "owner-a-license-119");
  assert.equal(found.data.coverage.indexedCount, FLEET);
  assert.equal(calls.length, 0);
  state.session = ownerB;
  await live.load("/api/licenses/search", {}, new URLSearchParams({ q: "node 119" }));
  assert.ok(calls.length > 0, "a different account cannot reuse the first account's catalog");
});

test("the durable inventory route shows membership rows before detailed list metadata finishes", async () => {
  const licenseIndexStore = memoryIndexStore();
  const { live, listReads } = harness({ licenseIndexStore });
  const seeded = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(seeded.state, "partial");
  assert.equal(seeded.data.licenses.length, FLEET);
  assert.equal(seeded.data.coverage.detailsComplete, false);
  assert.deepEqual(seeded.data.coverage.indexing, { indexedCount: 0, providerTotal: FLEET });
  assert.equal(seeded.sources.find(source => source.id === "licenses.ids").state, "ok");
  assert.equal(seeded.sources.find(source => source.id === "licenses.list").state, "unavailable");
  assert.equal(listReads(), 0);

  // The first follow-up answers with the identity rows immediately and hands the
  // bounded list walk to the request boundary, which is what keeps the walk from
  // being on the operator's screen.
  const detached = [];
  const armed = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams(), { background: work => { detached.push(work); } });
  assert.equal(armed.data.licenses.length, FLEET);
  assert.equal(armed.data.coverage.detailsComplete, false);
  assert.deepEqual(armed.data.coverage.indexing, { indexedCount: 0, providerTotal: FLEET });
  assert.ok(listReads() > 0);
  // The walk the boundary was handed is the one that completes the catalog, and
  // the answer after it is the promoted detail rows.
  await Promise.all(detached.splice(0));
  const complete = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(complete.state, "ok");
  assert.equal(complete.data.coverage.detailsComplete, undefined);
  assert.equal(complete.data.coverage.metadataComplete, true);
  assert.equal(complete.data.coverage.indexing, undefined);
  assert.equal(complete.data.licenses[0].nodeId, `${ownerA.walletAddress}-node-0`);
  assert.ok(listReads() > 0);
  assert.equal(complete.sources.find(source => source.id === "licenses.list").state, "ok");
});

test("a second read is served from the account index, and refresh=1 is the only read that rebuilds it", async () => {
  const { live, listReads } = harness();
  await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  const afterBuild = listReads();
  assert.ok(afterBuild > 0);

  const warm = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(warm.data.licenses.length, FLEET);
  assert.equal(listReads(), afterBuild);

  const forced = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams("refresh=1"));
  assert.equal(forced.state, "ok");
  assert.equal(forced.data.licenses.length, FLEET);
  assert.equal(forced.data.coverage.state, "complete");
  assert.equal("indexing" in forced.data.coverage, false);
  assert.ok(listReads() > afterBuild);
});

test("the License Pass inventory adapter waits for complete production-style D1 refresh", async () => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const indexStore = createD1LicenseIndexStore({ db, storageKey: "7c".repeat(32) });
  const walletAddress = `0x${"a".repeat(40)}`;
  const session = { ...ownerA, walletAddress };
  const { live, listReads } = harness({ licenseIndexStore: indexStore, session, rowsA: rowsFor(walletAddress) });
  try {
    // Start from a genuinely empty durable index. The first directory read can
    // only seed the verified membership skeleton; the private License Pass
    // adapter must then await the durable detail replacement rather than accept
    // that skeleton or a stale/indexing response as eligible inventory.
    const result = await live.readLicensePassInventory(session, { forceRefresh: true });
    assert.equal(result.snapshot.state, "ready");
    assert.equal(result.snapshot.coverage.state, "complete");
    assert.equal(result.snapshot.coverage.detailsComplete, undefined);
    assert.equal(result.snapshot.coverage.indexing, undefined);
    assert.equal(result.snapshot.coverage.indexedCount, FLEET);
    assert.equal(result.snapshot.coverage.providerTotal, FLEET);
    assert.equal(result.snapshot.licenses.length, FLEET);
    assert.ok(result.snapshot.licenses.every(row => row.ownerWalletAddress === walletAddress));
    assert.ok(listReads() > 0, "the D1-backed detail list walk completed before returning ready inventory");
  } finally {
    db.close();
  }
});

test("a wallet of more than 5,000 licenses resumes across requests and reuses a catalog inside the TTL", async () => {
  const licenseCount = 5005;
  const pageCap = 20;
  assert.ok(Math.ceil(licenseCount / pageCap) > 50);
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const indexStore = createD1LicenseIndexStore({ db, storageKey: "7c".repeat(32) });
  const walletAddress = `0x${"b".repeat(40)}`;
  const session = { ...ownerA, walletAddress };
  const { live, state, listReads } = harness({ licenseIndexStore: indexStore, session, rowsA: rowsFor(walletAddress, licenseCount) });
  state.listPageCap = pageCap;
  try {
    let built = null;
    let indexedAtLeastOnce = false;
    const readsAfterFirstRefusal = [];
    for (let attempt = 0; attempt < 40 && !built; attempt += 1) {
      try {
        built = await live.readLicensePassInventory(session, { forceRefresh: true });
      } catch (error) {
        assert.equal(error.code, "LICENSE_PASS_INVENTORY_INDEXING");
        assert.notEqual(error.code, "LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE");
        indexedAtLeastOnce = true;
        readsAfterFirstRefusal.push(listReads());
      }
    }
    assert.equal(indexedAtLeastOnce, true, "one segment cannot finish 5,005 licenses at 20 rows per page");
    assert.ok(readsAfterFirstRefusal[0] > 0);
    assert.ok(readsAfterFirstRefusal[0] < Math.ceil(licenseCount / pageCap));
    assert.ok(readsAfterFirstRefusal.at(-1) > readsAfterFirstRefusal[0], "a later request resumes the durable walk");
    assert.equal(built.snapshot.state, "ready");
    assert.equal(built.snapshot.licenses.length, licenseCount);
    // Keep the catalog inside LICENSE_CATALOG_TTL_MS but older than the 30s
    // fresh-replacement window. A fixed calendar date drifts out of TTL and
    // makes this test fail once CI runs more than a week later.
    const indexedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    db.exec(`UPDATE license_index_state SET indexed_at = '${indexedAt}', updated_at = '${indexedAt}' WHERE complete = 1`);
    const readsBeforeReuse = listReads();
    state.blockList = true;
    const reused = await live.readLicensePassInventory(session, { forceRefresh: true });
    assert.equal(listReads(), readsBeforeReuse, "a complete catalog inside the TTL does not start another list walk");
    assert.equal(reused.snapshot.state, "ready");
    assert.equal(reused.snapshot.coverage.indexing, undefined);
    assert.equal(reused.snapshot.coverage.passSnapshotMaxAgeMs, LICENSE_CATALOG_TTL_MS);
    assert.ok(reused.snapshot.coverage.passSnapshotMaxAgeMs > 30_000);
    assert.equal(reused.snapshot.licenses.length, licenseCount);
    assert.ok(reused.snapshot.licenses.every(row => row.ownerWalletAddress === walletAddress));
  } finally {
    db.close();
  }
});

test("wallet-create reads wallet defaults and does not walk a 5,005-license directory", async () => {
  const licenseCount = 5005;
  assert.ok(Math.ceil(licenseCount / 20) > 50);
  const walletAddress = `0x${"c".repeat(40)}`;
  const tenantId = "acct_large_wallet";
  const session = { ...ownerA, tenantId, walletAddress };
  const { live, calls } = harness({ session, rowsA: rowsFor(walletAddress, licenseCount) });
  let inventoryReads = 0;
  const feature = createLicensePass({
    store: createInMemoryLicensePassStore(),
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    now: () => Date.now(),
    sessions: { requireSession: async () => session },
    resolveTenantOwner: async () => ({ tenantId, subjectId: session.subjectId, walletAddress }),
    readWalletInventory: async (...args) => {
      inventoryReads += 1;
      return live.readLicensePassInventory(...args);
    },
    readWalletPassOptions: (value, options) => live.readLicensePassWalletOptions(value, options),
    providerSessionForTenant: async () => session,
    writeGate: () => ({ enabled: false, reason: "WRITE_NOT_APPROVED" }),
  });
  const context = { tenantId };
  await assert.rejects(() => feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name: "Foreign group",
    explicitOptIn: true,
    inventoryLimit: 1000,
    groupOverrides: [{ groupId: "not-this-wallet", leaseTerms: { sharePercentage: 60 } }],
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  }), error => error.code === "LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED" && error.status === 403);
  const created = await feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name: "Large wallet dispenser",
    explicitOptIn: true,
    inventoryLimit: 1000,
    groupOverrides: [],
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  });
  assert.equal(created.data.widget.state, "closed");
  assert.equal(created.data.widget.hasToken, true);
  assert.equal(created.data.terms.sharePercentage, 45);
  assert.equal(created.data.terms.durationMonths, 12);
  assert.equal(inventoryReads, 0);
  assert.equal(calls.some(call => call.path.includes("licenses_get_licenses") || call.path.includes("all_ids")), false);
});

test("a provider read beside the index fails on its own without discarding the rows", async () => {
  const { live, state } = harness();
  const complete = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(complete.state, "ok");

  state.failSummary = true;
  const partial = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(partial.state, "partial");
  assert.equal(partial.reason, "some_sources_unavailable");
  assert.equal(partial.data.licenses.length, FLEET);
  assert.equal(partial.data.summary, null);
  assert.equal(partial.sources.find(source => source.id === "licenses.uno-summary").state, "error");
  assert.equal(partial.sources.find(source => source.id === "licenses.list").state, "ok");
});

test("a failed group companion remains an explicit partial source, not an empty group success", async () => {
  const { live, state } = harness();
  const complete = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(complete.state, "ok");

  state.failGroups = true;
  const partial = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams("refresh=1"));
  assert.equal(partial.state, "partial");
  assert.equal(partial.data.licenses.length, FLEET);
  assert.equal(partial.data.groups.length, 0);
  assert.equal(partial.data.groupsError, "PROVIDER_READ_FAILED");
  assert.deepEqual(partial.sources.find(source => source.id === "licenses.groups"), { id: "licenses.groups", state: "error", code: "PROVIDER_READ_FAILED" });
});

test("an index that cannot be built is a failed read, not an empty inventory", async () => {
  const { live } = harness({ listRows: false });
  await assert.rejects(live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams()), error => error.status === 503);
});

test("the inventory snapshot is account-scoped", async () => {
  const { live, state } = harness();
  const a = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  state.session = ownerB;
  const b = await live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.ok(a.data.licenses.every(record => record.id.startsWith("owner-a-")));
  assert.ok(b.data.licenses.every(record => record.id.startsWith("owner-b-")));
  assert.equal(b.data.licenses.length, FLEET);
});

test("a session that ends during the account read is never answered", async () => {
  const { live, state } = harness();
  // The account-wide read is the one that can outlive its session, so the session
  // is resolved again after it: a read that started as A and finished as B is
  // refused rather than answered with either account's fleet.
  state.flipOnListRead = true;
  await assert.rejects(live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams()), error => error.code === "UPSTREAM_SUBJECT_MISMATCH" && error.status === 401);

  // The same read with a session that holds still is answered normally, so the
  // refusal above is the identity change and not the extra resolution.
  const steady = harness();
  const answered = await steady.live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams());
  assert.equal(answered.state, "ok");
  assert.equal(answered.data.licenses.length, FLEET);
});

test("the guarded rebuild rejects every other query", async () => {
  const { live, calls } = harness();
  for (const query of ["refresh=true", "refresh=0", "refresh=", "page=1", "q=node", "owner=other"]) {
    await assert.rejects(live.load(LICENSE_INVENTORY_ROUTE, {}, new URLSearchParams(query)), error => error.status === 400 && error.code === "LICENSE_DIRECTORY_QUERY_INVALID", query);
  }
  // A query the route refuses never reaches the provider.
  assert.deepEqual(calls, []);
});
