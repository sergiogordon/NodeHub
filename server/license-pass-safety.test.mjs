import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createLicensePass, createInMemoryLicensePassStore, describeLeaseTermStart, hashLicensePassToken } from "./license-pass.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createD1EarlyMatchInventoryStore } from "./storage/d1-early-match-inventory-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations, readMigrationSql } from "./storage/migration-fixtures.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";
import { createLiveData } from "./live-data.mjs";
import { deriveStorageKey, parseStorageKey, sealString } from "./storage/cloudflare-crypto.mjs";

const ACCOUNT = "acct_synthetic_pilot";
const OTHER = "acct_synthetic_other";
const SITE = "https://partner.example";
const START = Date.parse("2026-10-01T00:00:00.000Z");
const OWNER_WALLET = `0x${"a".repeat(40)}`;
const OTHER_WALLET = `0x${"b".repeat(40)}`;
const context = { tenantId: ACCOUNT };
const policy = { allowedOrigins: [SITE], hardLimit: 10, passExpiresAt: null };
const sessionFor = tenantId => ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress: tenantId === ACCOUNT ? OWNER_WALLET : OTHER_WALLET, accessToken: "synthetic-provider-session" });

function harness(kind, options = {}) {
  const db = kind === "d1" ? createSqliteD1() : null;
  db?.exec(readMigrationSql());
  const makeStore = () => db ? createD1LicensePassStore({ db, storageKey: "5b".repeat(32) }) : store;
  const store = db ? makeStore() : createInMemoryLicensePassStore();
  const rows = new Map(Array.from({ length: options.licenseCount ?? 40 }, (_, i) => [`synthetic-${i}`, { id: `synthetic-${i}`, ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false }]));
  const writes = [];
  const leases = new Map();
  let clock = START;
  const env = { NODEHUB_LICENSE_PASS_PILOT_TENANT: ACCOUNT, NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", ...options.env };
  const makeFeature = adapter => createLicensePass({
    store: adapter, env, now: () => clock,
    sessions: { requireSession: async ctx => {
      if (!ctx?.tenantId) throw Object.assign(new Error("SESSION_REQUIRED"), { status: 401 });
      return options.sessionOverride ? options.sessionOverride(ctx) : sessionFor(ctx.tenantId);
    } },
    readOwnedLicenses: async (session, ids) => { await options.afterOwnedRead?.(); return ids.map(id => rows.get(id)).filter(row => row?.ownerWalletAddress === session.walletAddress); },
    readWalletPassOptions: options.readWalletPassOptions ?? (async (session, { assertSession } = {}) => {
      if (typeof assertSession === "function") await assertSession(session);
      return {
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
        groups: typeof options.groups === "function" ? options.groups(session) : options.groups ?? [],
        walletSettings: typeof options.walletSettings === "function" ? options.walletSettings(session) : options.walletSettings ?? {
          licenseLeaseDefaultSharePercentage: 45,
          licenseLeaseDefaultDurationMonths: 12,
          licenseLeaseDefaultMinUptimePercentage: 50,
          licenseMarketplaceOn: false,
        },
      };
    }),
    readWalletInventory: options.readWalletInventory ?? (async (session, { assertSession } = {}) => {
      await options.beforeInventory?.(session);
      if (typeof assertSession === "function") await assertSession(session);
      const inventoryRows = [...rows.values()].filter(row => row.ownerWalletAddress?.toLowerCase() === session.walletAddress.toLowerCase());
      return {
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
        snapshot: {
          state: "ready",
          licenses: structuredClone(inventoryRows),
          coverage: { state: "complete", indexedCount: inventoryRows.length, providerTotal: inventoryRows.length, indexedAt: new Date(clock).toISOString() },
        },
        groups: typeof options.groups === "function" ? options.groups(session) : options.groups ?? [],
        walletSettings: typeof options.walletSettings === "function" ? options.walletSettings(session) : options.walletSettings ?? {
          licenseLeaseDefaultSharePercentage: 45,
          licenseLeaseDefaultDurationMonths: 12,
          licenseLeaseDefaultMinUptimePercentage: 50,
          licenseMarketplaceOn: false,
        },
      };
    }),
    validateWalletSelection: options.validateWalletSelection ?? (async (session, { licenseId, groupId = null, ownerWalletAddress, assertSession } = {}) => {
      await options.beforeSelection?.(session, licenseId);
      if (typeof assertSession === "function") await assertSession(session);
      if (session.walletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()) throw Object.assign(new Error("LICENSE_PASS_OWNER_REQUIRED"), { code: "LICENSE_PASS_OWNER_REQUIRED", status: 403 });
      const target = rows.get(licenseId);
      const groups = typeof options.groups === "function" ? options.groups(session) : options.groups ?? [];
      if (groupId !== null && !groups.some(group => group.id === groupId && group.licenseIds.includes(licenseId))) throw Object.assign(new Error("LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED"), { code: "LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED", status: 409 });
      return {
        target: target?.ownerWalletAddress?.toLowerCase() === session.walletAddress.toLowerCase() ? structuredClone(target) : null,
        groups,
        walletSettings: typeof options.walletSettings === "function" ? options.walletSettings(session) : options.walletSettings ?? {
          licenseLeaseDefaultSharePercentage: 45,
          licenseLeaseDefaultDurationMonths: 12,
          licenseLeaseDefaultMinUptimePercentage: 50,
          licenseMarketplaceOn: false,
        },
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      };
    }),
    providerSessionForTenant: async tenant => options.sessionLookup ? options.sessionLookup(tenant) : options.foreignSession ? sessionFor(OTHER) : sessionFor(tenant),
    resolveTenantOwner: async tenantId => options.ownerResolver ? options.ownerResolver(tenantId) : ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress: tenantId === ACCOUNT ? OWNER_WALLET : OTHER_WALLET }),
    request: async (path, request) => {
      writes.push({ path, body: request.body, timeoutMs: request.timeoutMs ?? null });
      if (path === LICENSE_PASS_SETTINGS_COMMAND.path && options.afterSettings) await options.afterSettings();
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        if (options.beforeCreate) await options.beforeCreate();
        const body = request.body;
        const end = new Date(clock);
        if (options.hardenedCreate) end.setUTCMonth(end.getUTCMonth() + body.durationMonths);
        else end.setTime(clock + 30 * 86400000);
        const lease = { licenseId: body.licenseId, leaseCode: `SYNTHETIC-CODE-${body.licenseId}`, sharePercentage: body.sharePercentage, minUptimePercentage: body.minUptimePercentage, startAt: new Date(clock).toISOString(), endAt: end.toISOString() };
        leases.set(body.licenseId, lease);
        if (options.hardenedCreate) return { id: lease.leaseCode, startAt: lease.startAt, endAt: lease.endAt };
      }
    },
    readQuarantineLease: options.quarantineRead ?? (async (_session, id) => leases.get(id) ?? null),
    readQuarantineListRow: options.quarantineRow ?? (async (_session, id) => rows.get(id)),
    sleep: async ms => { clock += ms; },
    readLeaseCode: options.readLeaseCode ?? (async (_session, id, readOptions) => {
      if (options.uncertain === "throw") throw Object.assign(new Error("synthetic readback unavailable"), { code: "PROVIDER_TIMEOUT" });
      if (options.seenRead) options.seenRead.push(readOptions ?? null);
      return options.uncertain ? null : options.providerReadback?.[id] ?? leases.get(id) ?? null;
    }),
    writeGate: options.disabled ? undefined : () => ({ enabled: true, reason: "SYNTHETIC_TEST_ONLY" }),
    settingsCommand: options.disabled ? undefined : { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: options.disabled ? undefined : { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
    rateLimit: options.rateLimit,
    readPublishedInventory: options.readPublishedInventory === null
      ? async () => null
      : options.readPublishedInventory ?? (async () => ({
        generation: 1,
        licenseIds: [...rows.values()].filter(row => row.isLeased !== true && row.isBound !== true).map(row => row.id),
      })),
    readPublishedInventoryGeneration: options.readPublishedInventoryGeneration ?? null,
  });
  const feature = makeFeature(store);
  const secondStore = db ? makeStore() : store;
  const second = makeFeature(secondStore);
  return { feature, second, makeFeature, store, secondStore, rows, writes, leases, db, env, now: () => clock, advance: ms => { clock += ms; }, close: () => db?.close() };
}

async function change(h, widget, action, body = {}, feature = h.feature) {
  const current = (await feature.ownerList(context, widget.widgetId)).data.widget;
  return (await feature.ownerPassUpdate(context, { widgetId: current.widgetId, expectedRevision: current.revision, action, ...body })).data;
}
async function pass(h, name, split, ids, extraPolicy = {}) {
  const created = (await h.feature.ownerPassUpdate(context, { action: "create", name, leaseTerms: { sharePercentage: split, durationMonths: 3, minUptimePercentage: 60, marketplaceOn: false }, policy: { ...policy, ...extraPolicy } })).data;
  assert.equal(created.widget.state, "closed");
  const published = await change(h, created.widget, "publish");
  assert.equal(published.widget.state, "closed", "token rotation must not resume a paused pass");
  await change(h, published.widget, "open");
  if (ids.length) await change(h, published.widget, "add-pool", { licenseIds: ids });
  return { widgetId: published.widget.widgetId, token: published.token };
}
const requestVisitorEmail = key => `visitor-${key}@example.test`;
const request = (h, p, key, feature = h.feature, origin = SITE) => feature.request({
  ...p,
  requestKey: `synthetic-request-${key}`,
  email: requestVisitorEmail(key),
}, { origin, clientKey: key });
async function walletPass(h, { name = "Wallet scoped dispenser", inventoryLimit = 1000, groupOverrides = [], allowedOrigins = [SITE] } = {}) {
  const created = (await h.feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name,
    explicitOptIn: true,
    inventoryLimit,
    groupOverrides,
    policy: { hardLimit: 0, allowedOrigins, passExpiresAt: null },
  })).data;
  const published = await change(h, created.widget, "publish");
  const opened = await change(h, published.widget, "open");
  return { widget: opened.widget, token: published.token, opened };
}
const creates = h => h.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path);
const providerSplits = JSON.parse(readFileSync(new URL("./fixtures/license-pass-provider-splits.json", import.meta.url), "utf8")).cases;
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

for (const kind of ["memory", "d1"]) test(`${kind}: explicit wallet opt-in opens without allocation, then claims one dynamically refreshed row using wallet defaults`, async () => {
  const h = harness(kind, { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const created = (await h.feature.ownerPassUpdate(context, {
      action: "wallet-create",
      name: "Wallet scoped dispenser",
      explicitOptIn: true,
      inventoryLimit: 1000,
      policy: { hardLimit: 0, allowedOrigins: [SITE], passExpiresAt: null },
    })).data;
    assert.equal(created.widget.scalableMode, true);
    assert.equal(created.widget.explicitOptIn, true);
    assert.equal(created.widget.hardLimit, 0);
    assert.equal(created.widget.passExpiresAt, null);
    assert.equal(created.widget.inventoryLimit, 1000);
    assert.equal(created.widget.state, "closed");
    assert.equal(created.widget.hasToken, true, "wallet create mints the integration token while the pass stays paused");
    assert.equal(typeof created.token, "string");
    assert.equal(h.writes.length, 0, "configuration reads and saves do not call provider write routes");

    const published = await change(h, created.widget, "publish");
    assert.equal(published.widget.state, "closed", "minting the visitor token does not open the pass");
    const opened = await change(h, published.widget, "open");
    assert.equal(opened.widget.state, "open");
    assert.equal(opened.inventory.ready, true);
    assert.equal(opened.inventory.availableCount, 40);
    assert.equal(opened.pool.available, 40);
    assert.equal(await h.store.countAdmissions(ACCOUNT, created.widget.widgetId), 0);
    assert.deepEqual(await h.store.listJobs(ACCOUNT, { limit: 10 }), [], "opening only reads/syncs current inventory; it creates no reservation or job");
    assert.equal(h.writes.length, 0);

    const allowed = (await h.feature.publicWidget(created.widget.widgetId, { origin: SITE })).data;
    const wrongOrigin = (await h.feature.publicWidget(created.widget.widgetId, { origin: "https://other.example" })).data;
    assert.equal(allowed.available, true);
    assert.equal(allowed.availableCount, 40, "scalable availability is current pool, not hardLimit minus lifetime admissions");
    assert.equal(wrongOrigin.available, false);
    assert.equal(wrongOrigin.availableCount, 0);

    const issued = await request(h, { widgetId: created.widget.widgetId, token: published.token }, "wallet-defaults");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-synthetic-\d+$/);
    assert.equal(creates(h).length, 1);
    const reservations = await h.store.listReservations(ACCOUNT, { widgetId: created.widget.widgetId });
    assert.equal(reservations.length, 1);
    assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${reservations[0].licenseId}`);
    assert.equal(reservations[0].ownerSubjectId, `owner-${ACCOUNT}`);
    assert.equal(reservations[0].ownerWalletAddress, OWNER_WALLET);
    assert.deepEqual(reservations[0].termsSnapshot, { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false });
    assert.equal(await h.store.countAdmissions(ACCOUNT, created.widget.widgetId), 1, "the first issue does not consume a lifetime hard limit of zero");

    const replay = await request(h, { widgetId: created.widget.widgetId, token: published.token }, "wallet-defaults");
    assert.equal(replay.data.leaseCode, issued.data.leaseCode);
    assert.equal(creates(h).length, 1, "same-key replay does not create a second provider lease");
    assert.equal((await h.store.countPool(ACCOUNT, { widgetId: created.widget.widgetId })).available, 39);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: wallet passes with no allowed origins accept any browser origin`, async () => {
  const h = harness(kind, { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h, { allowedOrigins: [], name: "Open origin optional" });
    const anyOrigin = (await h.feature.publicWidget(p.widget.widgetId, { origin: "https://foreign.example" })).data;
    assert.equal(anyOrigin.available, true);
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "wallet-open-origin", h.feature, "https://foreign.example");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-/);
    assert.equal(creates(h).length, 1);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: wallet refresh refills newly eligible inventory and retires newly ineligible availability`, async () => {
  const h = harness(kind, { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h);
    const before = await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 1000 });
    assert.equal(before.length, 40);
    h.rows.get("synthetic-0").isLeased = true;
    h.rows.set("synthetic-refill", { id: "synthetic-refill", ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false });
    const refreshed = await change(h, p.widget, "refresh-pool");
    assert.equal(refreshed.inventory.ready, true);
    assert.equal(refreshed.inventory.availableCount, 40, "one newly ineligible item is retired and one current eligible item is added");
    const after = await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 1000 });
    assert.equal(after.find(row => row.licenseId === "synthetic-0").state, "disabled");
    assert.equal(after.find(row => row.licenseId === "synthetic-refill").state, "available");
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widget.widgetId), 0);
    assert.deepEqual(await h.store.listJobs(ACCOUNT, { limit: 10 }), []);
    await assert.rejects(() => change(h, p.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 1001 }), error => error.code === "LICENSE_PASS_INVENTORY_LIMIT_INVALID");
  } finally { h.close(); }
});

const walletRows = async (h, widgetId) => ({
  snapshot: (await h.db.prepare("SELECT snapshot_id, state, refreshed_at FROM license_pass_inventory_snapshots WHERE tenant_id = ? AND widget_id = ?").bind(ACCOUNT, widgetId).first()),
  facts: (await h.db.prepare("SELECT license_id, snapshot_id, updated_at FROM license_pass_wallet_pool_facts WHERE tenant_id = ? AND widget_id = ? ORDER BY license_id").bind(ACCOUNT, widgetId).all()).results,
  pool: (await h.db.prepare("SELECT license_id, entry_id, state, updated_at FROM license_pass_pool WHERE tenant_id = ? AND widget_id = ? ORDER BY license_id").bind(ACCOUNT, widgetId).all()).results,
});

test("d1: an unchanged wallet refresh keeps its snapshot and rewrites no fact or pool row", async () => {
  const h = harness("d1", { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h);
    const before = await walletRows(h, p.widget.widgetId);
    assert.equal(before.snapshot.state, "ready");
    assert.equal(before.facts.length, 40);
    h.advance(15 * 60_000);
    await h.feature.scheduledWalletInventoryRefresh();
    const after = await walletRows(h, p.widget.widgetId);
    assert.equal(after.snapshot.snapshot_id, before.snapshot.snapshot_id, "the ready snapshot is kept");
    assert.equal(after.snapshot.state, "ready");
    assert.ok(after.snapshot.refreshed_at > before.snapshot.refreshed_at, "the check still counts as a fresh read");
    assert.deepEqual(after.facts, before.facts, "no fact row is rewritten");
    assert.deepEqual(after.pool, before.pool, "no pool row is rewritten");
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "after-unchanged-refresh");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-synthetic-/, "a visitor can still claim from the kept snapshot");
  } finally { h.close(); }
});

test("d1: a changed wallet refresh moves to a new snapshot and rewrites only the pool rows that changed", async () => {
  const h = harness("d1", { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h);
    const before = await walletRows(h, p.widget.widgetId);
    h.advance(15 * 60_000);
    h.rows.get("synthetic-0").isLeased = true;
    h.rows.set("synthetic-refill", { id: "synthetic-refill", ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false });
    await h.feature.scheduledWalletInventoryRefresh();
    const after = await walletRows(h, p.widget.widgetId);
    assert.notEqual(after.snapshot.snapshot_id, before.snapshot.snapshot_id);
    assert.equal(after.snapshot.state, "ready");
    const was = new Map(before.pool.map(row => [row.license_id, row]));
    const changed = after.pool.filter(row => JSON.stringify(row) !== JSON.stringify(was.get(row.license_id))).map(row => row.license_id).sort();
    assert.deepEqual(changed, ["synthetic-0", "synthetic-refill"], "only the retired and the added row are written");
    assert.equal(after.pool.find(row => row.license_id === "synthetic-0").state, "disabled");
    assert.equal(after.pool.find(row => row.license_id === "synthetic-refill").state, "available");
    assert.equal(after.facts.filter(row => row.snapshot_id === after.snapshot.snapshot_id).length, 40);
  } finally { h.close(); }
});

test("d1: a wallet refresh is not skipped while a listed row is held by a reservation", async () => {
  const h = harness("d1", { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h);
    const before = await walletRows(h, p.widget.widgetId);
    h.db.exec(`UPDATE license_pass_pool SET state = 'reserved', reservation_id = 'lpr_${"1".repeat(32)}', reserved_until = '2099-01-01T00:00:00.000Z' WHERE tenant_id = '${ACCOUNT}' AND license_id = 'synthetic-3'`);
    h.advance(15 * 60_000);
    await h.feature.scheduledWalletInventoryRefresh();
    const after = await walletRows(h, p.widget.widgetId);
    assert.notEqual(after.snapshot.snapshot_id, before.snapshot.snapshot_id, "the full sync runs");
    const held = after.facts.find(row => row.license_id === "synthetic-3");
    assert.equal(held.snapshot_id, before.snapshot.snapshot_id, "the held row stays off the new snapshot, as before");
    assert.equal(after.pool.find(row => row.license_id === "synthetic-3").state, "reserved");
    assert.equal(after.facts.filter(row => row.snapshot_id === after.snapshot.snapshot_id).length, 39);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: inventory above 10,000 candidates remains usable and refills around an issued lock`, async () => {
  const h = harness(kind, { licenseCount: 10_001, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    assert.equal(p.opened.inventory.ready, true);
    assert.equal(p.opened.inventory.availableCount, 1);

    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, `large-inventory-${kind}`);
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    const consumedLicenseId = reservation.licenseId;
    assert.equal(reservation.state, "assigned");
    assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${consumedLicenseId}`);

    // Keep the provider snapshot above the old 10,000-row lock lookup limit,
    // while making the issued row ineligible and introducing one replacement.
    for (const row of h.rows.values()) row.isLeased = true;
    h.rows.set("zz-synthetic-large-refill", {
      id: "zz-synthetic-large-refill",
      ownerWalletAddress: OWNER_WALLET,
      isLeased: false,
      isBound: false,
      flagged: false,
      inTransit: false,
    });

    const refreshed = await change(h, p.widget, "refresh-pool");
    assert.equal(refreshed.inventory.ready, true, "complete large lock lookups do not fail closed at 10,000 candidates");
    assert.equal(refreshed.inventory.availableCount, 1);
    const pool = await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(pool.find(row => row.licenseId === consumedLicenseId).state, "assigned", "the issued allocation stays locked after refill");
    assert.equal(pool.find(row => row.licenseId === "zz-synthetic-large-refill").state, "available");
    assert.equal(creates(h).length, 1, "read-only refill never creates a second provider lease");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: consuming a wallet row keeps its allocation locked while refill restores the selection ceiling`, async () => {
  const h = harness(kind, { licenseCount: 2, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h, { inventoryLimit: 2 });
    assert.equal(p.opened.inventory.availableCount, 2);

    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "consume-then-refill");
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    const [allocation] = await h.store.listAllocations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    const consumedLicenseId = reservation.licenseId;
    assert.equal(reservation.state, "assigned");
    assert.equal(allocation.state, "issued");
    assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${consumedLicenseId}`);
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.licenseId === consumedLicenseId).state, "assigned");
    assert.equal((await h.store.countPool(ACCOUNT, { widgetId: p.widget.widgetId })).available, 1);

    // Model the provider's post-issue eligibility change and a newly acquired
    // wallet-owned license. Refresh must retain the assigned row as a permanent
    // lock while replenishing only from the replacement currently eligible row.
    h.rows.get(consumedLicenseId).isLeased = true;
    h.rows.set("synthetic-replacement", { id: "synthetic-replacement", ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false });
    const refreshed = await change(h, p.widget, "refresh-pool");
    assert.equal(refreshed.inventory.ready, true);
    assert.equal(refreshed.inventory.availableCount, 2, "the dynamic inventory ceiling is restored by the replacement eligible row");
    const pool = await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(pool.find(row => row.licenseId === consumedLicenseId).state, "assigned", "consumed allocation remains locked across refresh");
    assert.equal(pool.find(row => row.licenseId === "synthetic-replacement").state, "available");
    assert.equal(pool.filter(row => row.state === "available").length, 2);
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widget.widgetId), 1, "refill does not turn inventory capacity into a lifetime admission counter");
    assert.equal(creates(h).length, 1, "refresh does not create another provider lease");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: tenant-wide durable locks are excluded before the wallet inventory ceiling`, async () => {
  const h = harness(kind, {
    licenseCount: 2,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
  });
  try {
    const first = await walletPass(h, { name: "First bounded wallet dispenser", inventoryLimit: 1 });
    await request(h, { widgetId: first.widget.widgetId, token: first.token }, "ceiling-first-widget");
    const [firstReservation] = await h.store.listReservations(ACCOUNT, { widgetId: first.widget.widgetId, limit: 10 });
    assert.equal(firstReservation.licenseId, "synthetic-0");
    assert.equal(firstReservation.state, "assigned");

    // The provider snapshot deliberately still reports synthetic-0 as
    // unleased. Its durable issued allocation in another widget must be
    // excluded before limit=1 is applied, otherwise the usable replacement is
    // crowded out and cannot refill this dispenser.
    const second = await walletPass(h, { name: "Second bounded wallet dispenser", inventoryLimit: 1 });
    const secondPool = await h.store.listPool(ACCOUNT, { widgetId: second.widget.widgetId, limit: 10 });
    assert.deepEqual(secondPool.map(row => row.licenseId), ["synthetic-1"]);
    await request(h, { widgetId: second.widget.widgetId, token: second.token }, "ceiling-second-widget");
    const [secondReservation] = await h.store.listReservations(ACCOUNT, { widgetId: second.widget.widgetId, limit: 10 });
    assert.equal(secondReservation.licenseId, "synthetic-1");
    assert.equal(creates(h).length, 2);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: scalable different-key claims reserve distinct wallet rows under concurrency`, async () => {
  const h = harness(kind, { licenseCount: 2, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  try {
    const p = await walletPass(h, { inventoryLimit: 2 });
    const outcomes = await Promise.allSettled([
      request(h, { widgetId: p.widget.widgetId, token: p.token }, "parallel-a", h.feature),
      request(h, { widgetId: p.widget.widgetId, token: p.token }, "parallel-b", h.second),
    ]);
    const fulfilled = outcomes.filter(result => result.status === "fulfilled");
    assert.equal(fulfilled.length, 2, `both claims should settle with two eligible rows: ${outcomes.map(result => result.reason?.code ?? "ok").join(",")}`);
    const reservations = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(reservations.length, 2);
    assert.equal(new Set(reservations.map(row => row.licenseId)).size, 2, "the durable claim transaction gives each key a distinct row");
    const allocations = await h.store.listAllocations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(allocations.filter(row => row.state === "issued").length, 2);
    assert.equal(creates(h).length, 2, "one provider CREATE is permitted for each winner");
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widget.widgetId), 2, "scalable capacity is current inventory, not a lifetime hard limit");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: concurrent scalable same-key replay has one reservation and one provider CREATE`, async () => {
  const createEntered = deferred();
  const finishCreate = deferred();
  const h = harness(kind, {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    beforeCreate: async () => { createEntered.resolve(); await finishCreate.promise; },
  });
  let first;
  let duplicate;
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    const body = { widgetId: p.widget.widgetId, token: p.token };
    first = request(h, body, "parallel-same", h.feature).then(data => ({ data }), error => ({ error }));
    await createEntered.promise;
    duplicate = request(h, body, "parallel-same", h.second).then(data => ({ data }), error => ({ error }));
    const duplicateResult = await duplicate;
    assert.equal(duplicateResult.error?.code, "LICENSE_PASS_GENERATION_UNCONFIRMED", "the in-flight winner keeps the original key recoverable without a second CREATE");
    finishCreate.resolve();
    const firstResult = await first;
    assert.ok(firstResult.data, `the one winning request should settle: ${firstResult.error?.code ?? ""}`);
    const reservations = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(reservations.length, 1);
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widget.widgetId), 1);
    assert.equal(creates(h).length, 1);
    const settledReplay = await request(h, body, "parallel-same", h.second);
    assert.equal(settledReplay.data.leaseCode, firstResult.data.data.leaseCode, "retrying the same key after the winner settles returns the durable assignment");
    assert.equal(creates(h).length, 1);
  } finally { finishCreate.resolve(); await Promise.allSettled([first, duplicate].filter(Boolean)); h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: refresh preserves reserved, issued, and ambiguous scalable inventory locks`, async () => {
  const createEntered = deferred();
  const finishFirstCreate = deferred();
  const options = {
    licenseCount: 4,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    beforeCreate: async () => { createEntered.resolve(); await finishFirstCreate.promise; },
  };
  const h = harness(kind, options);
  let pending;
  try {
    const p = await walletPass(h, { inventoryLimit: 4 });
    pending = request(h, { widgetId: p.widget.widgetId, token: p.token }, "lock-reserved", h.feature).then(data => ({ data }), error => ({ error }));
    await createEntered.promise;
    const [reserved] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(reserved.state, "reserved");
    assert.equal((await h.store.readAllocationForTenant({ tenantId: ACCOUNT, reservationId: reserved.reservationId })).state, "reserved");
    await change(h, p.widget, "refresh-pool");
    assert.equal((await h.store.readReservationByIdForTenant({ tenantId: ACCOUNT, reservationId: reserved.reservationId })).state, "reserved", "refresh cannot clear a live reservation");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.licenseId === reserved.licenseId).state, "reserved");
    finishFirstCreate.resolve();
    const issuedResult = await pending;
    assert.ok(issuedResult.data, `the reserved claim should settle once: ${issuedResult.error?.code ?? ""}`);
    pending = null;
    const issued = await h.store.readReservationByIdForTenant({ tenantId: ACCOUNT, reservationId: reserved.reservationId });
    assert.equal(issued.state, "assigned");
    h.rows.get(issued.licenseId).isLeased = true;
    await change(h, p.widget, "refresh-pool");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.licenseId === issued.licenseId).state, "assigned", "issued inventory remains locked when provider eligibility changes");

    options.uncertain = "throw";
    await assert.rejects(() => request(h, { widgetId: p.widget.widgetId, token: p.token }, "lock-ambiguous", h.second), error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    const ambiguous = (await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.claimHash !== issued.claimHash);
    const ambiguousAllocation = await h.store.readAllocationForTenant({ tenantId: ACCOUNT, reservationId: ambiguous.reservationId });
    assert.equal(ambiguousAllocation.state, "ambiguous");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.licenseId === ambiguous.licenseId).state, "disabled");
    await change(h, p.widget, "refresh-pool");
    assert.equal((await h.store.readAllocationForTenant({ tenantId: ACCOUNT, reservationId: ambiguous.reservationId })).state, "ambiguous", "refresh cannot settle or unlock an ambiguous provider outcome");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 })).find(row => row.licenseId === ambiguous.licenseId).state, "disabled");
    assert.equal(creates(h).length, 2, "refresh performs no provider CREATE; only the two customer claims did");
  } finally { finishFirstCreate.resolve(); if (pending) await pending; h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: issuance uses the published generation and does not wait on a fresh catalog`, async () => {
  let requestStarted = false;
  const h = harness(kind, {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    readWalletInventory: async (session, { assertSession } = {}) => {
      if (requestStarted) throw Object.assign(new Error("LICENSE_PASS_INVENTORY_INDEXING"), { code: "LICENSE_PASS_INVENTORY_INDEXING", status: 503 });
      if (typeof assertSession === "function") await assertSession();
      return {
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
        snapshot: {
          state: "ready",
          licenses: [{ id: "synthetic-0", ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false, leaseState: "not_leased" }],
          coverage: { state: "complete", indexedCount: 1, providerTotal: 1, indexedAt: new Date(START).toISOString() },
        },
        groups: [],
        walletSettings: {
          licenseLeaseDefaultSharePercentage: 45,
          licenseLeaseDefaultDurationMonths: 12,
          licenseLeaseDefaultMinUptimePercentage: 50,
          licenseMarketplaceOn: false,
        },
      };
    },
    readPublishedInventory: async () => ({ generation: 7, licenseIds: ["synthetic-0", "global-only-license"] }),
  });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    await h.store.addPoolEntries([{
      tenantId: ACCOUNT,
      entryId: "global-only-entry",
      licenseId: "global-only-license",
      alias: null,
      leaseState: "not_leased",
      state: "available",
      addedAt: new Date(START).toISOString(),
      updatedAt: new Date(START).toISOString(),
    }]);
    h.advance(60_000);
    requestStarted = true;
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "published-generation");
    assert.equal(creates(h).length, 1);
    assert.equal(creates(h)[0].body.licenseId, "synthetic-0");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-synthetic-0$/);
    const globalEntry = (await h.store.listPool(ACCOUNT, { limit: 10 })).find(row => row.licenseId === "global-only-license");
    assert.equal(globalEntry.widgetId ?? null, null, "the legacy tenant-global row remains outside the wallet-scoped pass");
    assert.equal(globalEntry.state, "available", "a published id without a wallet pool row is not claimed");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: no published generation is a retryable busy and creates nothing`, async () => {
  let inventoryReads = 0;
  const h = harness(kind, {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    beforeInventory: () => { inventoryReads += 1; },
    readPublishedInventory: null,
  });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    const readsAfterOpen = inventoryReads;
    await h.store.addPoolEntries([{
      tenantId: ACCOUNT,
      entryId: "global-only-entry",
      licenseId: "global-only-license",
      alias: null,
      leaseState: "not_leased",
      state: "available",
      addedAt: new Date(START).toISOString(),
      updatedAt: new Date(START).toISOString(),
    }]);
    await assert.rejects(
      () => request(h, { widgetId: p.widget.widgetId, token: p.token }, "published-busy"),
      error => error.code === "LICENSE_PASS_BUSY" && error.status === 503,
    );
    assert.equal(inventoryReads, readsAfterOpen, "a missing generation does not start a catalog read");
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widget.widgetId), 0);
    assert.equal((await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId })).length, 0);
    const globalEntry = (await h.store.listPool(ACCOUNT, { limit: 10 })).find(row => row.licenseId === "global-only-license");
    assert.equal(globalEntry.state, "available");
    assert.equal(creates(h).length, 0);
  } finally { h.close(); }
});

test("d1: a published claim joins the snapshot and does not page license ids", async () => {
  const tenantId = `acct_${"c".repeat(32)}`;
  const ctx = { tenantId };
  const session = { tenantId, subjectId: "owner-join", walletAddress: OWNER_WALLET, accessToken: "synthetic-provider-session" };
  let generation = null;
  let listed = false;
  const h = harness("d1", {
    licenseCount: 3,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    sessionOverride: () => session,
    sessionLookup: () => session,
    ownerResolver: id => ({ tenantId: id, subjectId: session.subjectId, walletAddress: OWNER_WALLET }),
    readPublishedInventory: async () => { listed = true; throw new Error("published id list must stay off the claim"); },
    readPublishedInventoryGeneration: async () => generation,
  });
  const revise = async (widgetId, action) => {
    const widget = (await h.feature.ownerList(ctx, widgetId)).data.widget;
    return (await h.feature.ownerPassUpdate(ctx, { widgetId, expectedRevision: widget.revision, action })).data;
  };
  try {
    const created = (await h.feature.ownerPassUpdate(ctx, {
      action: "wallet-create",
      name: "Joined snapshot",
      explicitOptIn: true,
      inventoryLimit: 3,
      policy: { hardLimit: 0, allowedOrigins: [SITE], passExpiresAt: null },
    })).data;
    const published = await revise(created.widget.widgetId, "publish");
    const opened = await revise(published.widget.widgetId, "open");
    await assert.rejects(
      () => request(h, { widgetId: opened.widget.widgetId, token: published.token }, "join-missing-generation"),
      error => error.code === "LICENSE_PASS_BUSY" && error.status === 503,
    );
    assert.equal(listed, false);
    assert.equal((await h.store.listReservations(tenantId, { widgetId: opened.widget.widgetId })).length, 0);
    const inventory = createD1EarlyMatchInventoryStore({ db: h.db });
    const started = await inventory.beginBuild(tenantId, 1_700_000_000_000);
    await inventory.finishBuild(tenantId, started.generation, {
      observedAt: 1_700_000_000_000,
      licenses: [
        { id: "synthetic-0", isLeased: true },
        { id: "synthetic-1", isLeased: false },
      ],
      audience: [],
    });
    generation = started.generation;
    const issued = await request(h, { widgetId: opened.widget.widgetId, token: published.token }, "join-published");
    assert.equal(listed, false, "the claim joins the published rows instead of loading their ids");
    assert.equal(creates(h)[0].body.licenseId, "synthetic-1");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-synthetic-1$/);
    await assert.rejects(
      () => request(h, { widgetId: opened.widget.widgetId, token: published.token }, "join-nothing-left"),
      error => error.code === "LICENSE_PASS_POOL_EMPTY" && error.status === 409,
    );
    const pool = await h.store.listPool(tenantId, { widgetId: opened.widget.widgetId, limit: 10 });
    assert.equal(pool.find(row => row.licenseId === "synthetic-0").state, "available", "a published leased row is not reserved");
    assert.equal(pool.find(row => row.licenseId === "synthetic-2").state, "available", "a pool row missing from the published snapshot is not reserved");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: a published read failure stays busy and an empty generation is pool empty`, async () => {
  const failed = harness(kind, {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    readPublishedInventory: async () => { throw new Error("catalog unavailable"); },
  });
  const empty = harness(kind, {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    readPublishedInventory: async () => ({ generation: 3, licenseIds: [] }),
  });
  try {
    const failedPass = await walletPass(failed);
    await assert.rejects(
      () => request(failed, { widgetId: failedPass.widget.widgetId, token: failedPass.token }, "published-read-failed"),
      error => error.code === "LICENSE_PASS_BUSY" && error.status === 503,
    );
    assert.equal((await failed.store.listReservations(ACCOUNT, { widgetId: failedPass.widget.widgetId })).length, 0);
    assert.equal(creates(failed).length, 0);
    const opened = await walletPass(empty);
    await assert.rejects(
      () => request(empty, { widgetId: opened.widget.widgetId, token: opened.token }, "published-empty"),
      error => error.code === "LICENSE_PASS_POOL_EMPTY" && error.status === 409,
    );
    assert.equal(creates(empty).length, 0);
    assert.equal((await empty.store.listReservations(ACCOUNT, { widgetId: opened.widget.widgetId })).length, 0);
  } finally { failed.close(); empty.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: a live-bound published candidate falls through before create`, async () => {
  let inventoryReads = 0;
  const h = harness(kind, {
    licenseCount: 2,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    beforeInventory: () => { inventoryReads += 1; },
    readPublishedInventory: async () => ({ generation: 4, licenseIds: ["synthetic-0", "synthetic-1"] }),
  });
  try {
    const p = await walletPass(h);
    const readsAfterOpen = inventoryReads;
    const ordered = (await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 }))
      .sort((left, right) => left.addedAt === right.addedAt ? left.entryId.localeCompare(right.entryId) : left.addedAt.localeCompare(right.addedAt));
    const first = ordered[0].licenseId;
    const second = ordered[1].licenseId;
    h.rows.get(first).isLeased = true;
    h.rows.get(first).isBound = true;
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "live-bound-fallthrough");
    assert.equal(inventoryReads, readsAfterOpen);
    assert.equal(creates(h).length, 1);
    assert.equal(creates(h)[0].body.licenseId, second);
    assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${second}`);
    const pool = await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(pool.find(row => row.licenseId === first).state, "unavailable_already_leased");
    assert.equal(pool.find(row => row.licenseId === second).state, "assigned");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: wallet default drift cannot replace the pass terms a create sends`, async () => {
  const walletSettings = {
    licenseLeaseDefaultSharePercentage: 45,
    licenseLeaseDefaultDurationMonths: 12,
    licenseLeaseDefaultMinUptimePercentage: 55,
    licenseMarketplaceOn: false,
  };
  const h = harness(kind, { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" }, walletSettings });
  try {
    const p = await walletPass(h);
    assert.deepEqual(
      { sharePercentage: p.opened.terms.sharePercentage, durationMonths: p.opened.terms.durationMonths, minUptimePercentage: p.opened.terms.minUptimePercentage, marketplaceOn: p.opened.terms.marketplaceOn },
      { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: false },
    );
    walletSettings.licenseLeaseDefaultSharePercentage = 50;
    walletSettings.licenseMarketplaceOn = true;
    const refreshed = await change(h, p.widget, "refresh-pool");
    assert.equal(refreshed.terms.sharePercentage, 45);
    assert.equal(refreshed.terms.marketplaceOn, false);
    const configured = await change(h, p.widget, "wallet-configure", { explicitOptIn: true });
    assert.equal(configured.terms.sharePercentage, 45);
    assert.equal(configured.terms.minUptimePercentage, 55);
    assert.equal(configured.terms.marketplaceOn, false);
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, `pass-terms-${kind}`);
    assert.equal(issued.data.unoSharePercentage, 45);
    assert.equal(issued.data.minimumUptimePercentage, 55);
    const create = creates(h).at(-1);
    assert.equal(create.body.sharePercentage, 45);
    assert.equal(create.body.durationMonths, 12);
    assert.equal(create.body.minUptimePercentage, 55);
    const settings = h.writes.find(write => write.path === LICENSE_PASS_SETTINGS_COMMAND.path && write.body.licenseId === create.body.licenseId);
    assert.equal(settings.body.leaseDefaultSharePercentage, 45);
    assert.equal(settings.body.leaseDefaultDurationMonths, 12);
    assert.equal(settings.body.leaseDefaultMinUptimePercentage, 55);
    assert.equal(settings.body.marketplaceOn, false);
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.deepEqual(reservation.termsSnapshot, { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: false });
    const allocation = await h.store.readAllocation(reservation.reservationId);
    assert.equal(allocation.reason, "READBACK_CONFIRMED");
    assert.equal(allocation.sharePercentage, 45);
    assert.equal(allocation.minUptimePercentage, 55);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: a readback whose share or uptime differs from the pass terms is not issued`, async () => {
  const h = harness(kind, {
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    walletSettings: {
      licenseLeaseDefaultSharePercentage: 45,
      licenseLeaseDefaultDurationMonths: 12,
      licenseLeaseDefaultMinUptimePercentage: 55,
      licenseMarketplaceOn: false,
    },
    readLeaseCode: async (_session, licenseId) => ({
      licenseId,
      leaseCode: `SYNTHETIC-CODE-${licenseId}`,
      startAt: new Date(START).toISOString(),
      endAt: new Date(START + 86_400_000).toISOString(),
      sharePercentage: 50,
      minUptimePercentage: 55,
    }),
  });
  const alerts = [];
  const original = console.error;
  console.error = (...args) => { alerts.push(args.map(value => String(value)).join(" ")); };
  try {
    const p = await walletPass(h);
    await assert.rejects(
      () => request(h, { widgetId: p.widget.widgetId, token: p.token }, `readback-mismatch-${kind}`),
      error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED",
    );
    assert.equal(creates(h).length, 1);
    assert.equal(creates(h)[0].body.sharePercentage, 45);
    assert.equal(creates(h)[0].body.minUptimePercentage, 55);
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    const allocation = await h.store.readAllocation(reservation.reservationId);
    assert.notEqual(allocation.state, "issued");
    assert.notEqual(allocation.reason, "READBACK_CONFIRMED");
    assert.equal(allocation.state, "ambiguous");
    assert.equal(allocation.reason, "READBACK_TERMS_MISMATCH");
    assert.equal(allocation.sharePercentage, null);
    assert.equal(typeof reservation.leaseCode === "string" && reservation.leaseCode.length > 0, false);
    const alert = alerts.map(line => { try { return JSON.parse(line); } catch { return null; } }).find(event => event?.event === "license_pass_readback_terms_mismatch");
    assert.deepEqual(
      { expectedSharePercentage: alert?.expectedSharePercentage, expectedMinUptimePercentage: alert?.expectedMinUptimePercentage, observedSharePercentage: alert?.observedSharePercentage, observedMinUptimePercentage: alert?.observedMinUptimePercentage },
      { expectedSharePercentage: 45, expectedMinUptimePercentage: 55, observedSharePercentage: 50, observedMinUptimePercentage: 55 },
    );
  } finally {
    console.error = original;
    h.close();
  }
});

test("wallet group overrides are accepted only for fresh same-owner membership and supply lease terms", async () => {
  const h = harness("memory", {
    licenseCount: 1,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    groups: [{ id: "owner-group", licenseIds: ["synthetic-0"] }],
  });
  try {
    const p = await walletPass(h, { groupOverrides: [{ groupId: "owner-group", leaseTerms: { sharePercentage: 60 } }] });
    const issued = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "group-override");
    assert.equal(issued.data.leaseCode, "SYNTHETIC-CODE-synthetic-0");
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(reservation.selectedGroupId, "owner-group");
    assert.deepEqual(reservation.termsSnapshot, { sharePercentage: 60, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false });
    assert.equal(creates(h).length, 1);
  } finally { h.close(); }
});

test("scalable ambiguous recovery is owner/wallet/pass scoped and never calls provider CREATE again", async () => {
  const options = { uncertain: "throw", env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CAP1_PILOT: "1" } };
  const h = harness("memory", options);
  try {
    const p = await walletPass(h);
    await assert.rejects(() => request(h, { widgetId: p.widget.widgetId, token: p.token }, "scalable-recovery"), error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    assert.equal(creates(h).length, 1);
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal(reservation.scalableMode, true);
    assert.equal(reservation.ownerSubjectId, `owner-${ACCOUNT}`);
    assert.equal(reservation.ownerWalletAddress, OWNER_WALLET);
    options.uncertain = false;
    await change(h, p.widget, "close");
    const recovered = await h.feature.ownerReconcile(context, { reservationId: reservation.reservationId });
    assert.equal(recovered.data.state, "issued");
    assert.equal(creates(h).length, 1, "read-only reconciliation did not issue a second lease");
    const allocation = await h.store.readAllocation(reservation.reservationId);
    assert.equal(allocation.state, "issued");
  } finally { h.close(); }
});

test("scalable confirmed absence frees the same request key and a thrown read stays quarantined", async () => {
  const absentOptions = { uncertain: true, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" }, seenRead: [] };
  const absent = harness("memory", absentOptions);
  try {
    const pass = await walletPass(absent);
    await assert.rejects(() => request(absent, { widgetId: pass.widget.widgetId, token: pass.token }, "same-key"), (error) => error.code === "LICENSE_PASS_GENERATION_FAILED");
    assert.equal(creates(absent).length, 1);
    assert.equal(absent.writes.filter((row) => row.path.endsWith("licenses_create_license_lease")).every((row) => row.timeoutMs === 20_000), true);
    assert.equal(absentOptions.seenRead.some((options) => options?.timeoutMs === 20_000), true);
    const [first] = await absent.store.listReservations(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 10 });
    const allocation = await absent.store.readAllocation(first.reservationId);
    assert.equal(allocation.state, "released");
    assert.equal(allocation.reason, "PROVIDER_LEASE_ABSENT");
    assert.equal((await absent.store.listPool(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 20 })).find((row) => row.licenseId === first.licenseId).state, "available");
    absentOptions.uncertain = false;
    const retried = await request(absent, { widgetId: pass.widget.widgetId, token: pass.token }, "same-key");
    assert.equal(typeof retried.data.leaseCode, "string");
    assert.equal(creates(absent).length, 2);
  } finally { absent.close(); }

  const thrownOptions = { uncertain: "throw", env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } };
  const thrown = harness("memory", thrownOptions);
  try {
    const pass = await walletPass(thrown);
    await assert.rejects(() => request(thrown, { widgetId: pass.widget.widgetId, token: pass.token }, "thrown-key"), (error) => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    await assert.rejects(() => request(thrown, { widgetId: pass.widget.widgetId, token: pass.token }, "thrown-key", thrown.second), (error) => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    assert.equal(creates(thrown).length, 1);
    const [reservation] = await thrown.store.listReservations(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 10 });
    assert.equal((await thrown.store.readAllocation(reservation.reservationId)).state, "ambiguous");
    assert.equal((await thrown.store.listPool(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 20 })).find((row) => row.licenseId === reservation.licenseId).state, "disabled");
    thrownOptions.uncertain = true;
    const released = await thrown.feature.ownerReconcile(context, { reservationId: reservation.reservationId });
    assert.equal(released.data.state, "released");
    assert.equal(creates(thrown).length, 1);
    assert.equal((await thrown.store.listPool(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 20 })).find((row) => row.licenseId === reservation.licenseId).state, "available");
    thrownOptions.uncertain = false;
    const retried = await request(thrown, { widgetId: pass.widget.widgetId, token: pass.token }, "thrown-key");
    assert.equal(typeof retried.data.leaseCode, "string");
    assert.equal(creates(thrown).length, 2);
  } finally { thrown.close(); }
});

test("the scheduled incident reconcile settles only that ambiguous allocation", async () => {
  const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
  const reservationId = "lpr_0c906cc2f63ff5947c06e6176021d5ef";
  const widgetId = "lpw_99365eabf1d10a54bb5eabb0357fee86";
  async function seed(h) {
    const at = new Date(START).toISOString();
    await h.store.addPoolEntries([{ tenantId, entryId: "entry-incident", licenseId: "synthetic-0", alias: null, leaseState: "not_leased", state: "available", addedAt: at, updatedAt: at }]);
    const reserved = await h.store.reservePoolEntry({ tenantId, reservationId, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at });
    assert.equal(reserved.reserved, true);
    await h.store.insertReservation({
      reservation: {
        tenantId, reservationId, widgetId, entryId: reserved.entry.entryId, licenseId: "synthetic-0", alias: null,
        claimHash: "cd".repeat(32), state: "reserved", leaseCode: null, createdAt: at, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at, scalableMode: true,
        termsSnapshot: { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false },
      },
      job: { tenantId, jobId: "lpj_incidentreconcile00000000000001", reservationId, kind: "provider_generation", status: "queued", reason: null, createdAt: at, updatedAt: at },
    });
    const retiredAt = new Date(START + 1000).toISOString();
    assert.equal(await h.store.retirePoolEntry({ tenantId, entryId: reserved.entry.entryId, reservationId, updatedAt: retiredAt }), true);
    assert.equal(await h.store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: retiredAt }), true);
    assert.equal(await h.store.updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "PROVIDER_OUTCOME_AMBIGUOUS", updatedAt: retiredAt }), true);
    return reserved.entry.entryId;
  }
  const owner = {
    sessionLookup: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET, accessToken: "synthetic-provider-session" }),
    ownerResolver: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET }),
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_INCIDENT_SWEEP: "1" },
  };
  const issued = harness("memory", owner);
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    await seed(issued);
    const at = new Date(START).toISOString();
    issued.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-INCIDENT-CODE", sharePercentage: 45, minUptimePercentage: 50, startAt: at, endAt: new Date(START + 86_400_000).toISOString() });
    await issued.feature.scheduledWalletInventoryRefresh();
    assert.equal((await issued.store.readAllocation(reservationId)).state, "issued");
    assert.equal((await issued.store.readReservationById(reservationId)).state, "assigned");
    assert.equal((await issued.store.listPool(tenantId))[0].state, "assigned");
    assert.equal(creates(issued).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).filter((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.length, 1);
    assert.equal(logged[0].outcome, "issued");
    assert.equal(logged[0].leasePresent, true);
    assert.equal(logged[0].reservationId, reservationId);
    assert.equal(JSON.stringify(logged[0]).includes("SYNTHETIC"), false);
    assert.equal(JSON.stringify(logged[0]).includes("synthetic-0"), false);
    lines.length = 0;
    await issued.feature.scheduledWalletInventoryRefresh();
    assert.equal(lines.filter((line) => line.includes("license_pass_reconcile")).length, 0);
  } finally { console.log = original; issued.close(); }

  const absent = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    const entryId = await seed(absent);
    await absent.feature.scheduledWalletInventoryRefresh();
    assert.equal((await absent.store.readAllocation(reservationId)).state, "released");
    assert.equal((await absent.store.readAllocation(reservationId)).reason, "RECONCILE_NO_LEASE");
    assert.equal((await absent.store.listPool(tenantId)).find((row) => row.entryId === entryId).state, "available");
    assert.equal((await absent.store.readReservationById(reservationId)).leaseCode, null);
    assert.notEqual((await absent.store.readReservationById(reservationId)).claimHash, "cd".repeat(32));
    assert.equal(creates(absent).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.outcome, "released");
    assert.equal(logged.leasePresent, false);
    assert.equal(JSON.stringify(logged).includes("synthetic-0"), false);
  } finally { console.log = original; absent.close(); }

  // Without NODEHUB_LICENSE_PASS_INCIDENT_SWEEP=1 the cron leaves the settled incident
  // alone: no reconcile, no pool audit, and the allocation is untouched.
  const off = harness("memory", { ...owner, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(off);
    const at = new Date(START).toISOString();
    off.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-INCIDENT-CODE", sharePercentage: 45, minUptimePercentage: 50, startAt: at, endAt: new Date(START + 86_400_000).toISOString() });
    await off.feature.scheduledWalletInventoryRefresh();
    assert.equal((await off.store.readAllocation(reservationId)).state, "ambiguous");
    assert.equal((await off.store.readReservationById(reservationId)).state, "released");
    assert.equal(lines.filter((line) => line.includes("license_pass_reconcile") || line.includes("license_pass_pool_audit")).length, 0);
    assert.equal(creates(off).length, 0);
  } finally { console.log = original; off.close(); }
});

test("incident reconcile records only a lease this request created", async () => {
  const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
  const reservationId = "lpr_0c906cc2f63ff5947c06e6176021d5ef";
  const widgetId = "lpw_99365eabf1d10a54bb5eabb0357fee86";
  const termsSnapshot = { sharePercentage: 50, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: true };
  async function seed(h) {
    const at = new Date(START).toISOString();
    await h.store.addPoolEntries([{ tenantId, entryId: "entry-incident", licenseId: "synthetic-0", alias: null, leaseState: "not_leased", state: "available", addedAt: at, updatedAt: at }]);
    const reserved = await h.store.reservePoolEntry({ tenantId, reservationId, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at });
    assert.equal(reserved.reserved, true);
    await h.store.insertReservation({
      reservation: {
        tenantId, reservationId, widgetId, entryId: reserved.entry.entryId, licenseId: "synthetic-0", alias: null,
        claimHash: "cd".repeat(32), state: "reserved", leaseCode: null, createdAt: at, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at, scalableMode: true,
        termsSnapshot,
      },
      job: { tenantId, jobId: "lpj_incidentreconcile00000000000001", reservationId, kind: "provider_generation", status: "queued", reason: null, createdAt: at, updatedAt: at },
    });
    const retiredAt = new Date(START + 1000).toISOString();
    assert.equal(await h.store.retirePoolEntry({ tenantId, entryId: reserved.entry.entryId, reservationId, updatedAt: retiredAt }), true);
    assert.equal(await h.store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: retiredAt }), true);
    assert.equal(await h.store.updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "PROVIDER_OUTCOME_AMBIGUOUS", updatedAt: retiredAt }), true);
  }
  const owner = {
    sessionLookup: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET, accessToken: "synthetic-provider-session" }),
    ownerResolver: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET }),
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_INCIDENT_SWEEP: "1" },
  };
  const lines = [];
  const original = console.log;
  const startAt = new Date(START).toISOString();
  const endAt = new Date(START + 86_400_000).toISOString();

  const numeric = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(numeric);
    numeric.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-INCIDENT-CODE", sharePercentage: "50", minUptimePercentage: "55", startAt, endAt });
    await numeric.feature.scheduledWalletInventoryRefresh();
    const allocation = await numeric.store.readAllocation(reservationId);
    assert.equal(allocation.state, "issued");
    assert.equal(allocation.sharePercentage, 50);
    assert.equal(allocation.minUptimePercentage, 55);
    assert.equal((await numeric.store.readReservationById(reservationId)).state, "assigned");
    assert.equal(creates(numeric).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.outcome, "issued");
    assert.equal(logged.leasePresent, true);
    assert.equal(JSON.stringify(logged).includes("SYNTHETIC"), false);
    assert.equal(JSON.stringify(logged).includes("synthetic-0"), false);
  } finally { console.log = original; numeric.close(); }

  const drifted = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(drifted);
    drifted.leases.set("synthetic-0", { licenseId: "SYNTHETIC-0", leaseCode: "SYNTHETIC-INCIDENT-CODE", sharePercentage: 45, minUptimePercentage: 50, startAt, endAt });
    await drifted.feature.scheduledWalletInventoryRefresh();
    const allocation = await drifted.store.readAllocation(reservationId);
    assert.equal(allocation.state, "released");
    assert.equal(allocation.reason, "PREEXISTING_LEASE");
    assert.equal(allocation.sharePercentage, null);
    assert.equal((await drifted.store.readReservationById(reservationId)).leaseCode, null);
    assert.equal((await drifted.store.readReservationById(reservationId)).state, "released");
    assert.equal((await drifted.store.listPool(tenantId))[0].state, "available");
    assert.equal(creates(drifted).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.outcome, "released");
    assert.equal(logged.providerCode, "PREEXISTING_LEASE");
    assert.equal(JSON.stringify(lines).includes("SYNTHETIC-INCIDENT-CODE"), false);
  } finally { console.log = original; drifted.close(); }

  const foreign = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(foreign);
    foreign.leases.set("synthetic-0", { licenseId: "synthetic-9", leaseCode: "SYNTHETIC-FOREIGN-CODE", sharePercentage: 50, minUptimePercentage: 55, startAt, endAt });
    await foreign.feature.scheduledWalletInventoryRefresh();
    assert.equal((await foreign.store.readAllocation(reservationId)).state, "ambiguous");
    assert.equal((await foreign.store.readReservationById(reservationId)).leaseCode, null);
    assert.equal(creates(foreign).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.outcome, "unconfirmed");
    assert.equal(logged.leasePresent, false);
    assert.equal(logged.providerCode, "LICENSE_ID");
    assert.equal(JSON.stringify(logged).includes("SYNTHETIC"), false);
    assert.equal(JSON.stringify(logged).includes("synthetic-9"), false);
  } finally { console.log = original; foreign.close(); }

  const collapsed = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(collapsed);
    collapsed.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-INCIDENT-CODE", sharePercentage: 50, minUptimePercentage: 55, startAt, endAt: startAt });
    await collapsed.feature.scheduledWalletInventoryRefresh();
    assert.equal((await collapsed.store.readAllocation(reservationId)).state, "ambiguous");
    assert.equal(creates(collapsed).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_reconcile");
    assert.equal(logged.outcome, "unconfirmed");
    assert.equal(logged.providerCode, "TIMESTAMP");
    assert.equal(JSON.stringify(logged).includes("SYNTHETIC"), false);
  } finally { console.log = original; collapsed.close(); }

  const predating = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(predating);
    const createdAt = new Date(START).toISOString();
    predating.leases.set("synthetic-0", {
      licenseId: "synthetic-0",
      leaseCode: "SYNTHETIC-FOREIGN-HISTORY",
      sharePercentage: 50,
      minUptimePercentage: 55,
      startAt: "2026-06-22T16:28:46.194Z",
      endAt: "2027-06-22T16:28:46.194Z",
    });
    await predating.feature.scheduledWalletInventoryRefresh();
    assert.equal((await predating.store.readReservationById(reservationId)).leaseCode, null);
    assert.equal((await predating.store.readReservationById(reservationId)).state, "released");
    assert.notEqual((await predating.store.readReservationById(reservationId)).claimHash, "cd".repeat(32));
    assert.equal((await predating.store.readAllocation(reservationId)).reason, "PREEXISTING_LEASE");
    assert.equal((await predating.store.listPool(tenantId))[0].state, "available");
    assert.equal(creates(predating).length, 0);
    const logged = lines.map((line) => JSON.parse(line)).filter((row) => row.event === "license_pass_occupancy");
    assert.equal(logged[0].occupancy, "available");
    assert.equal(logged[0].reason, "NOT_LIVE");
    assert.equal(logged[0].isBound, false);
    assert.equal(logged[0].isLeased, false);
    assert.equal(JSON.stringify(lines).includes("SYNTHETIC-FOREIGN-HISTORY"), false);
    assert.equal(createdAt < "2026-06-22T16:28:46.194Z", false);
  } finally { console.log = original; predating.close(); }

  const boundHistory = harness("memory", owner);
  console.log = (line) => lines.push(String(line));
  try {
    lines.length = 0;
    await seed(boundHistory);
    boundHistory.rows.get("synthetic-0").isBound = true;
    boundHistory.rows.get("synthetic-0").leaseUserId = "synthetic-operator";
    boundHistory.leases.set("synthetic-0", {
      licenseId: "synthetic-0",
      leaseCode: "SYNTHETIC-BOUND-OPERATOR",
      sharePercentage: 50,
      minUptimePercentage: 55,
      startAt: "2026-06-22T16:28:46.194Z",
      endAt: "2027-06-22T16:28:46.194Z",
    });
    await boundHistory.feature.scheduledWalletInventoryRefresh();
    assert.equal((await boundHistory.store.readReservationById(reservationId)).leaseCode, null);
    assert.equal((await boundHistory.store.listPool(tenantId))[0].state, "unavailable_already_leased");
    const logged = lines.map((line) => JSON.parse(line)).find((row) => row.event === "license_pass_occupancy");
    assert.equal(logged.occupancy, "bound");
    assert.equal(logged.reason, "DEVICE_BOUND");
    assert.equal(logged.hasLeaseUser, true);
    assert.equal(JSON.stringify(lines).includes("SYNTHETIC-BOUND-OPERATOR"), false);
    assert.equal(JSON.stringify(lines).includes("synthetic-operator"), false);
  } finally { console.log = original; boundHistory.close(); }
});

test("a stored pre-existing lease code is purged and the claim can take another license", async () => {
  const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
  const reservationId = "lpr_0c906cc2f63ff5947c06e6176021d5ef";
  const widgetId = "lpw_99365eabf1d10a54bb5eabb0357fee86";
  const h = harness("memory", {
    sessionLookup: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET, accessToken: "synthetic-provider-session" }),
    ownerResolver: async (tenant) => ({ tenantId: tenant, subjectId: `owner-${tenant}`, walletAddress: OWNER_WALLET }),
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_INCIDENT_SWEEP: "1" },
  });
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const at = new Date(START).toISOString();
    await h.store.addPoolEntries([{ tenantId, entryId: "entry-incident", licenseId: "synthetic-0", alias: null, leaseState: "not_leased", state: "available", addedAt: at, updatedAt: at }]);
    const reserved = await h.store.reservePoolEntry({ tenantId, reservationId, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at });
    await h.store.insertReservation({
      reservation: {
        tenantId, reservationId, widgetId, entryId: reserved.entry.entryId, licenseId: "synthetic-0", alias: null,
        claimHash: "cd".repeat(32), state: "reserved", leaseCode: null, createdAt: at, expiresAt: new Date(START + 60_000).toISOString(), updatedAt: at, scalableMode: true,
        termsSnapshot: { sharePercentage: 50, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: true },
      },
      job: { tenantId, jobId: "lpj_incidentreconcile00000000000001", reservationId, kind: "provider_generation", status: "queued", reason: null, createdAt: at, updatedAt: at },
    });
    assert.equal(await h.store.assignReservation({
      tenantId, entryId: reserved.entry.entryId, reservationId, leaseCode: "SYNTHETIC-STORED-FOREIGN", updatedAt: new Date(START + 2000).toISOString(),
      leaseStartAt: "2026-06-22T16:28:46.194Z", leaseEndAt: "2027-06-22T16:28:46.194Z", sharePercentage: 45, minUptimePercentage: 55,
    }), true);
    h.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-STORED-FOREIGN", sharePercentage: 45, minUptimePercentage: 55, startAt: "2026-06-22T16:28:46.194Z", endAt: "2027-06-22T16:28:46.194Z" });
    await h.feature.scheduledWalletInventoryRefresh();
    const reservation = await h.store.readReservationById(reservationId);
    assert.equal(reservation.state, "released");
    assert.equal(reservation.leaseCode, null);
    assert.notEqual(reservation.claimHash, "cd".repeat(32));
    assert.equal((await h.store.readAllocation(reservationId)).state, "released");
    assert.equal((await h.store.readAllocation(reservationId)).reason, "PREEXISTING_LEASE");
    assert.equal((await h.store.readAllocation(reservationId)).leaseStartAt, null);
    assert.equal((await h.store.listPool(tenantId))[0].state, "available");
    assert.equal(JSON.stringify(lines).includes("SYNTHETIC-STORED-FOREIGN"), false);
    lines.length = 0;
    await h.feature.scheduledWalletInventoryRefresh();
    assert.equal(lines.filter((line) => line.includes("license_pass_reconcile")).length, 0);
  } finally { console.log = original; h.close(); }
});

test("preflight skips a live bound lease and creates on the next free license", async () => {
  const boundLicenseId = { current: null };
  const walletSettings = {
    licenseLeaseDefaultSharePercentage: 45,
    licenseLeaseDefaultDurationMonths: 12,
    licenseLeaseDefaultMinUptimePercentage: 50,
    licenseMarketplaceOn: false,
  };
  const h = harness("memory", {
    licenseCount: 2,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    // The catalog snapshot stays unbound, which is how an already-bound license
    // remained dispensable. Only the activation read reports the live binding.
    validateWalletSelection: async (session, { licenseId, ownerWalletAddress, assertSession } = {}) => {
      if (typeof assertSession === "function") await assertSession(session);
      if (session.walletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()) throw Object.assign(new Error("LICENSE_PASS_OWNER_REQUIRED"), { code: "LICENSE_PASS_OWNER_REQUIRED", status: 403 });
      const target = structuredClone(h.rows.get(licenseId));
      if (target && licenseId === boundLicenseId.current) {
        target.isBound = true;
        target.leaseUserId = "synthetic-operator";
      }
      return {
        target: target?.ownerWalletAddress?.toLowerCase() === session.walletAddress.toLowerCase() ? target : null,
        groups: [],
        walletSettings,
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      };
    },
  });
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const pass = await walletPass(h, { name: "Bound skip" });
    const pool = await h.store.listPool(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 10 });
    const ordered = [...pool].sort((left, right) => left.addedAt === right.addedAt ? left.entryId.localeCompare(right.entryId) : left.addedAt.localeCompare(right.addedAt));
    const first = ordered[0];
    const second = ordered[1];
    boundLicenseId.current = first.licenseId;
    const issued = await request(h, { widgetId: pass.widget.widgetId, token: pass.token }, "skip-bound");
    assert.equal(creates(h).length, 1);
    assert.equal(creates(h)[0].body.licenseId, second.licenseId);
    assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${second.licenseId}`);
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: pass.widget.widgetId, limit: 10 })).find(row => row.licenseId === first.licenseId).state, "unavailable_already_leased");
    assert.equal(JSON.stringify(lines).includes("synthetic-operator"), false);
    const refreshed = await change(h, pass.widget, "refresh-pool");
    assert.equal(refreshed.poolEntries.find(row => row.licenseId === first.licenseId).state, "unavailable_already_leased");
  } finally { console.log = original; h.close(); }
});

test("production cannot issue or admit an HTTP claim using an ephemeral store", async () => {
  const h = harness("memory", { env: { NODE_ENV: "production" } });
  try {
    const a = await pass(h, "Ephemeral", 50, ["synthetic-0"]);
    await assert.rejects(() => request(h, a, "ephemeral"), e => e.code === "LICENSE_PASS_DURABLE_STORE_REQUIRED");
    await assert.rejects(() => h.feature.claim({ ...a, requestKey: "synthetic-http-claim-key" }, { origin: SITE, requirePolicy: true }), e => e.code === "LICENSE_PASS_DURABLE_STORE_REQUIRED");
    assert.equal(h.writes.length, 0);
    assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
  } finally { h.close(); }
});

test("Node legacy pool refresh attaches only the selected row and preserves its identity through replay and issuance", async () => {
  const h = harness("memory");
  try {
    const legacy = (await h.feature.ownerUpdate(context, { action: "publish", name: "Legacy pool", leaseTerms: { sharePercentage: 75 } })).data;
    await h.feature.ownerUpdate(context, { action: "add-pool", licenseIds: ["synthetic-0", "synthetic-1"] });
    const original = await h.store.listPool(ACCOUNT), selected = original.find(row => row.licenseId === "synthetic-0"), untouched = original.find(row => row.licenseId === "synthetic-1");
    assert.equal(selected.widgetId, undefined);
    const upgraded = (await h.feature.ownerPassUpdate(context, { action: "save", widgetId: legacy.widget.widgetId, expectedRevision: 0, policy, leaseTerms: { sharePercentage: 75 } })).data;
    assert.equal(upgraded.widget.state, "closed");
    h.rows.get("synthetic-0").alias = "Refreshed legacy license"; h.advance(1000);
    for (let attempt = 0; attempt < 2; attempt++) {
      const refreshed = await change(h, upgraded.widget, "add-pool", { licenseIds: ["synthetic-0"] }, h.second);
      assert.equal(refreshed.poolResult[0].outcome, "refreshed"); assert.equal(refreshed.pool.available, 1);
      assert.equal(refreshed.poolEntries[0].entryId, selected.entryId);
    }
    const rows = await h.store.listPool(ACCOUNT), rebound = rows.find(row => row.licenseId === "synthetic-0");
    assert.equal(rows.length, 2); assert.equal(rebound.widgetId, upgraded.widget.widgetId);
    assert.equal(rebound.addedAt, selected.addedAt); assert.equal(rebound.alias, "Refreshed legacy license");
    assert.deepEqual(rows.find(row => row.licenseId === "synthetic-1"), untouched);
    const sibling = await pass(h, "Sibling isolated pool", 55, []);
    const rejected = await change(h, sibling, "add-pool", { licenseIds: ["synthetic-0"] });
    assert.equal(rejected.poolResult[0].outcome, "conflict"); assert.equal(rejected.pool.total, 0);
    await change(h, upgraded.widget, "open");
    const issued = await request(h, { widgetId: upgraded.widget.widgetId, token: legacy.token }, "legacy-refresh");
    assert.equal(issued.data.leaseCode, "SYNTHETIC-CODE-synthetic-0");
    assert.equal(await h.store.countAdmissions(ACCOUNT, upgraded.widget.widgetId), 1);
    assert.equal(creates(h).length, 1); assert.deepEqual((await h.store.listPool(ACCOUNT)).find(row => row.licenseId === "synthetic-1"), untouched);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: pass proof is bound to the exact widget and reservation, not just a valid key`, async () => {
  const h = harness(kind);
  try {
    const a = await pass(h, "Proof scope A", 50, ["synthetic-0"]);
    const b = await pass(h, "Proof scope B", 55, ["synthetic-1"]);
    const keyA = "synthetic-key-for-widget-a";
    const keyB = "synthetic-key-for-widget-b";
    const reservationA = await request(h, a, keyA);
    const reservationB = await request(h, b, keyB);
    const claimA = await hashLicensePassToken(`synthetic-request-${keyA}`);
    const claimB = await hashLicensePassToken(`synthetic-request-${keyB}`);
    const durableA = await h.store.readReservationByClaim({ tenantId: ACCOUNT, widgetId: a.widgetId, claimHash: claimA });
    const durableB = await h.store.readReservationByClaim({ tenantId: ACCOUNT, widgetId: b.widgetId, claimHash: claimB });
    assert.ok(durableA?.reservationId);
    assert.ok(durableB?.reservationId);

    const passA = await h.feature.readPass(durableA.reservationId, `synthetic-request-${keyA}`);
    assert.equal(passA.data.passId, durableA.reservationId);
    await assert.rejects(
      () => h.feature.readPass(durableB.reservationId, `synthetic-request-${keyA}`), // readPass(passB, keyA)
      error => error.code === "LICENSE_PASS_PASS_TOKEN_INVALID",
    );
    const keyAHash = claimA;
    assert.equal(await h.store.readReservationByProof({
      tenantId: ACCOUNT,
      widgetId: b.widgetId,
      reservationId: durableA.reservationId,
      claimHash: keyAHash,
    }), null, "a reservation proof cannot be reinterpreted under another widget");
  } finally { h.close(); }
});

test("pass membership and exact owned-row reads overlap without accepting an unowned or mismatched row", async () => {
  const session = sessionFor(ACCOUNT);
  for (const invalid of [null, "owner", "selector"]) {
    let release;
    let timer;
    const rowStarted = new Promise(resolve => { release = resolve; });
    let identities = 0, rows = 0;
    const live = createLiveData({ request: async path => {
      if (path.endsWith("licenses_get_all_ids")) {
        identities += 1;
        await rowStarted;
        return [{ id: "synthetic-parallel", alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false }];
      }
      if (path.endsWith("licenses_get_licenses")) {
        rows += 1;
        release();
        return [{ id: invalid === "selector" ? "synthetic-other" : "synthetic-parallel", ownerWalletAddress: invalid === "owner" ? `0x${"99".repeat(20)}` : session.walletAddress }];
      }
      throw new Error("unexpected synthetic provider route");
    } });
    try {
      const result = Promise.race([
        live.readLicensePassTargets(session, ["synthetic-parallel"]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("target reads did not overlap")), 1000); }),
      ]);
      if (invalid) await assert.rejects(result, { code: invalid === "owner" ? "UPSTREAM_SUBJECT_MISMATCH" : "LICENSE_NOT_AVAILABLE" });
      else assert.equal((await result)[0].id, "synthetic-parallel");
      assert.equal(identities, 1);
      assert.equal(rows, 1);
    } finally { clearTimeout(timer); release(); }
  }
});

test("issuance validation and lease readback do not wait on the account catalog when the selected row reports its flags", async () => {
  const session = sessionFor(ACCOUNT);
  const row = {
    id: "synthetic-point",
    alias: "Point",
    ownerWalletAddress: session.walletAddress,
    isBound: false,
    isLeased: false,
    flagged: false,
    inTransit: false,
    leaseState: "not_leased",
  };
  let releaseCatalog;
  const catalog = new Promise(resolve => { releaseCatalog = resolve; });
  const calls = [];
  const live = createLiveData({ request: async path => {
    calls.push(path);
    if (path.endsWith("licenses_get_all_ids") || path.endsWith("license_groups_get_all")) return catalog;
    if (path.endsWith("licenses_get_licenses")) return [row];
    if (path.endsWith("wallet_settings_get")) return [];
    if (path.endsWith("get_lease_id_by_license")) return { leaseCode: "SYNTHETIC-CODE", startAt: "2026-10-13T00:00:00.000Z", endAt: "2027-10-13T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 50 };
    throw new Error(`unexpected synthetic provider route ${path}`);
  } });
  const verified = await Promise.race([
    live.validateLicensePassSelection(session, { licenseId: row.id, ownerWalletAddress: session.walletAddress, includeGroups: false, assertSession: async () => {} }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("catalog read blocked issuance validation")), 50)),
  ]);
  assert.equal(verified.target.id, row.id);
  assert.equal(verified.target.isLeased, false);
  assert.equal(verified.target.flagged, false);
  assert.equal(verified.target.inTransit, false);
  assert.deepEqual(verified.groups, []);
  const lease = await Promise.race([
    live.readLicensePassLease(session, row.id),
    new Promise((_, reject) => setTimeout(() => reject(new Error("catalog read blocked lease readback")), 50)),
  ]);
  assert.equal(lease.leaseCode, "SYNTHETIC-CODE");
  assert.equal(lease.licenseId, row.id);
  assert.equal(calls.some(path => path.endsWith("licenses_get_all_ids") || path.endsWith("license_groups_get_all")), false);
  const withoutTransit = { ...row };
  delete withoutTransit.inTransit;
  const transitCalls = [];
  const transitLive = createLiveData({ request: async path => {
    transitCalls.push(path);
    if (path.endsWith("licenses_get_all_ids") || path.endsWith("license_groups_get_all")) return catalog;
    if (path.endsWith("licenses_get_licenses")) return [withoutTransit];
    if (path.endsWith("wallet_settings_get")) return [];
    throw new Error(`unexpected synthetic provider route ${path}`);
  } });
  const unreportedTransit = await Promise.race([
    transitLive.validateLicensePassSelection(session, { licenseId: row.id, ownerWalletAddress: session.walletAddress }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("omitted inTransit waited on the catalog")), 50)),
  ]);
  assert.equal(unreportedTransit.target.inTransit, false);
  assert.equal(transitCalls.some(path => path.endsWith("licenses_get_all_ids")), false);
  releaseCatalog();
});

test("a selected row that omits an eligibility boolean still merges fresh membership, and group overrides still read groups", async () => {
  const session = sessionFor(ACCOUNT);
  const calls = [];
  const live = createLiveData({ request: async path => {
    calls.push(path.split("/").at(-1));
    if (path.endsWith("licenses_get_all_ids")) return [{ id: "synthetic-incomplete", alias: "Incomplete", isBound: false, isLeased: true, attested: null, flagged: false, inTransit: false }];
    if (path.endsWith("licenses_get_licenses")) return [{ id: "synthetic-incomplete", ownerWalletAddress: session.walletAddress, leaseState: "not_leased" }];
    if (path.endsWith("wallet_settings_get")) return [];
    if (path.endsWith("license_groups_get_all")) return [{ id: "group-1", name: "Group", licenseCount: 1, licenseIds: ["synthetic-incomplete"], licenses: [], createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" }];
    throw new Error(`unexpected synthetic provider route ${path}`);
  } });
  const incomplete = await live.validateLicensePassSelection(session, { licenseId: "synthetic-incomplete", ownerWalletAddress: session.walletAddress });
  assert.equal(incomplete.target.isLeased, true, "membership true overrides a row that omitted isLeased");
  assert.equal(calls.includes("licenses_get_all_ids"), true);
  assert.equal(calls.includes("license_groups_get_all"), false);
  calls.length = 0;
  const grouped = await live.validateLicensePassSelection(session, { licenseId: "synthetic-incomplete", groupId: "group-1", ownerWalletAddress: session.walletAddress, includeGroups: true });
  assert.equal(grouped.groups[0].id, "group-1");
  assert.equal(calls.includes("license_groups_get_all"), true);
  calls.length = 0;
  const observed = [];
  const skippedWallet = await live.validateLicensePassSelection(session, {
    licenseId: "synthetic-incomplete",
    ownerWalletAddress: session.walletAddress,
    includeWalletSettings: false,
    onRead: (phase, ms) => observed.push({ phase, ms }),
  });
  assert.equal(skippedWallet.walletSettings, null);
  assert.equal(calls.includes("wallet_settings_get"), false);
  assert.equal(observed.some(row => row.phase === "target" && Number.isInteger(row.ms)), true);
  assert.equal(observed.some(row => row.phase === "wallet"), false);
  await assert.rejects(
    () => live.validateLicensePassSelection(session, { licenseId: "synthetic-incomplete", groupId: "missing-group", ownerWalletAddress: session.walletAddress, includeGroups: true }),
    { code: "LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED" },
  );
});

test("public issuance logs phase durations without license identifiers", async () => {
  const h = harness("memory", { env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" } });
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const pass = await walletPass(h);
    await request(h, { widgetId: pass.widget.widgetId, token: pass.token }, "phase-log");
    const logged = lines.map(line => JSON.parse(line)).filter(row => row.event === "license_pass_issue_phases");
    assert.equal(logged.length, 1);
    assert.equal(logged[0].scalable, true);
    const names = logged[0].phases.map(phase => phase.phase);
    for (const phase of ["recover", "admit", "inventory", "expire", "reserve", "session", "lookup", "facts", "renew", "reread", "prevalidate", "cas", "settings", "create", "readback", "settle"]) assert.ok(names.includes(phase), phase);
    assert.equal(names.filter(name => name === "revalidate").length, 0, "a pass with no group override keeps one eligibility read");
    const text = JSON.stringify(logged[0]);
    assert.equal(text.includes("synthetic"), false);
    assert.equal(text.includes("@"), false);
    for (const phase of logged[0].phases) assert.deepEqual(Object.keys(phase), ["phase", "ms"]);
  } finally { console.log = original; h.close(); }
});

test("fresh owned-license reads retain flags, transit, eligibility and owner identity", async () => {
  const session = sessionFor(ACCOUNT);
  for (const field of ["flagged", "inTransit", "isBound", "isLeased"]) {
    let identityReads = 0;
    const live = createLiveData({ request: async path => {
      if (path.endsWith("licenses_get_all_ids")) {
        identityReads += 1;
        return [{ id: "synthetic-fresh", alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false, ...(identityReads > 1 ? { [field]: true } : {}) }];
      }
      if (path.endsWith("licenses_get_licenses")) return [{ id: "synthetic-fresh", ownerWalletAddress: session.walletAddress, flagged: false, inTransit: false, isBound: false, isLeased: false, flagReason: "Synthetic eligibility fact", leaseState: "not_leased" }];
      throw new Error("unexpected synthetic provider route");
    } });
    const [initial] = await live.readLicensePassTargets(session, ["synthetic-fresh"]);
    assert.equal(identityReads, 1, "one fresh membership read per validation");
    assert.equal(initial[field], false);
    const [target] = await live.readLicensePassTargets(session, ["synthetic-fresh"]);
    assert.equal(identityReads, 2);
    assert.equal(target[field], true, `${field} from the latest read must override stale false`);
    assert.equal(target.flagReason, "Synthetic eligibility fact");
    assert.equal(target.leaseState, "not_leased");
    assert.equal(target.ownerWalletAddress, session.walletAddress);
  }
});

test("alias verification uses the fresh list row, including an explicit clear", async () => {
  const session = sessionFor(ACCOUNT);
  let listAlias = null, omitAlias = false;
  const live = createLiveData({ request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [{ id: "synthetic-fresh", alias: "stale", isBound: false, isLeased: false, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [{ id: "synthetic-fresh", ownerWalletAddress: session.walletAddress, ...(omitAlias ? {} : { alias: listAlias }) }];
    throw new Error("unexpected synthetic provider route");
  } });
  assert.equal((await live.readLicensePassTargets(session, ["synthetic-fresh"], { requireListAlias: true }))[0].alias, null);
  listAlias = "updated";
  assert.equal((await live.readLicensePassTargets(session, ["synthetic-fresh"], { requireListAlias: true }))[0].alias, "updated");
  omitAlias = true;
  await assert.rejects(() => live.readLicensePassTargets(session, ["synthetic-fresh"], { requireListAlias: true }), { code: "LICENSE_ALIAS_READ_UNAVAILABLE" });
});

function syntheticLeaseReadback(rawLease) {
  const session = sessionFor(ACCOUNT);
  return createLiveData({ request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [{ id: "synthetic-0", alias: "Synthetic", isBound: false, isLeased: true, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [{ id: "synthetic-0", alias: "Synthetic", ownerWalletAddress: session.walletAddress, isBound: false, isLeased: true }];
    if (path.endsWith("get_lease_id_by_license")) return typeof rawLease === "function" ? rawLease() : rawLease;
    throw new Error("unexpected synthetic provider route");
  } });
}

test("provider lease timestamps normalize strict offsets and truncate fractional precision at the boundary", async () => {
  const session = sessionFor(ACCOUNT);
  const cases = [
    ["2026-10-13T18:10:05.068123+00:00", "2026-10-13T18:10:05.068Z"],
    ["2026-01-01T00:30:00.068123+01:00", "2025-12-31T23:30:00.068Z"],
    ["2026-01-01T00:30:00.068999-01:00", "2026-01-01T01:30:00.068Z"],
    ["2024-02-29T12:00:00.1Z", "2024-02-29T12:00:00.100Z"],
  ];
  for (const [input, expected] of cases) {
    const rawLease = { leaseCode: "SYNTHETIC-CODE", startAt: input, endAt: "2027-01-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 50 };
    // Each adapter receives a distinct raw result.
    const current = syntheticLeaseReadback(rawLease);
    assert.equal((await current.readLicensePassLease(session, "synthetic-0")).startAt, expected, input);
  }
});

test("provider lease timestamp normalization rejects invalid dates, unknown offsets, and four-digit year overflow", async () => {
  const session = sessionFor(ACCOUNT);
  for (const input of [
    "2026-02-30T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z\n",
    "2026-01-01T00:00:00.000-00:00",
    "2026-01-01T00:00:00.000+24:00",
    "2026-01-01T00:00:00.000+02:60",
    "0000-01-01T00:00:00.000+00:01",
    "9999-12-31T23:59:59.999-00:01",
  ]) {
    const live = syntheticLeaseReadback({ leaseCode: "SYNTHETIC-CODE", startAt: input, endAt: "2027-01-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 50 });
    await assert.rejects(() => live.readLicensePassLease(session, "synthetic-0"), { code: "LICENSE_PASS_LEASE_TIMESTAMP_INVALID" }, input);
  }
});

test("D1 retains its fixed-width timestamp invariant while normalized readback safely settles one existing admission", async () => {
  const leaseState = { value: null };
  const live = syntheticLeaseReadback(() => leaseState.value);
  const h = harness("d1", { readLeaseCode: (session, id) => live.readLicensePassLease(session, id) });
  try {
    const pilot = await pass(h, "Timestamp recovery", 45, ["synthetic-0"]);
    await change(h, pilot, "save", { leaseTerms: { sharePercentage: 45, durationMonths: 3, minUptimePercentage: 50, marketplaceOn: false } });
    await assert.rejects(() => request(h, pilot, "timestamp-recovery"), error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    assert.equal(creates(h).length, 1, "the ambiguous admission attempted exactly one provider create");
    const activity = (await h.feature.ownerActivity(context, { widgetId: pilot.widgetId })).data;
    const reservationId = activity.allocations[0].reservationId;
    const reservation = await h.store.readReservationById(reservationId);
    assert.equal(reservation.state, "released");
    assert.equal(activity.allocations[0].state, "ambiguous");

    const rawStart = "2026-10-13T18:10:05.068123+00:00";
    const rawEnd = "2027-10-13T18:10:05.068123+00:00";
    await assert.rejects(() => h.store.reconcileReservation({
      tenantId: ACCOUNT, entryId: reservation.entryId, reservationId,
      leaseCode: "SYNTHETIC-CODE-synthetic-0", updatedAt: new Date(START + 1000).toISOString(),
      leaseStartAt: rawStart, leaseEndAt: rawEnd, sharePercentage: 45, minUptimePercentage: 50,
    }), error => error.message === "LICENSE_PASS_STORAGE_INVALID");
    assert.equal((await h.store.readReservationById(reservationId)).state, "released", "noncanonical provider stamps are rejected before durable settlement");

    leaseState.value = { leaseCode: "SYNTHETIC-CODE-synthetic-0", startAt: rawStart, endAt: "2026-10-13T18:10:05.068999+00:00", sharePercentage: 45, minUptimePercentage: 50 };
    await assert.rejects(() => h.feature.ownerReconcile(context, { reservationId }), error => error.code === "LICENSE_PASS_RECONCILE_MISMATCH");
    assert.equal((await h.store.readReservationById(reservationId)).state, "released", "same-millisecond truncated lease dates cannot settle an admission");
    assert.equal((await h.store.readAllocation(reservationId)).state, "ambiguous");
    assert.equal(creates(h).length, 1, "rejecting collapsed timestamps does not repeat provider create");

    leaseState.value = { leaseCode: "SYNTHETIC-CODE-synthetic-0", startAt: rawStart, endAt: rawEnd, sharePercentage: 45, minUptimePercentage: 50 };
    const settled = await h.feature.ownerReconcile(context, { reservationId });
    assert.equal(settled.data.state, "issued");
    assert.equal(settled.data.leaseStartsAt, "2026-10-13T18:10:05.068Z");
    assert.equal(settled.data.leaseEndsAt, "2027-10-13T18:10:05.068Z");
    const assigned = await h.store.readReservationById(reservationId);
    const allocation = await h.store.readAllocation(reservationId);
    assert.equal(assigned.state, "assigned");
    assert.equal(typeof assigned.leaseCode, "string");
    assert.ok(assigned.leaseCode.length > 0);
    assert.equal(allocation.state, "issued");
    assert.equal(creates(h).length, 1, "reconciliation reads and settles the existing provider lease without another create");
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) {
  test(`${kind}: synthetic provider UNO 55/45 and 75/25 readbacks determine every split view`, async () => {
    const h = harness(kind, { providerReadback: Object.fromEntries(providerSplits.map(row => [row.licenseId, row.providerLease])) });
    try {
      for (const row of providerSplits) {
        const a = await pass(h, `UNO ${row.expectedUno}`, row.expectedUno, [row.licenseId]);
        await change(h, a, "save", { leaseTerms: { marketplaceOn: true } });
        const owner = (await h.feature.ownerList(context, a.widgetId)).data;
        assert.equal(owner.terms.sharePercentage, row.providerLease.sharePercentage);
        assert.equal(owner.terms.unoSharePercentage, row.expectedUno);
        assert.equal(owner.terms.uloSharePercentage, row.expectedUlo);
        const listed = owner.passes.find(p => p.widgetId === a.widgetId);
        assert.equal(listed.unoSharePercentage, row.expectedUno);
        assert.equal(listed.uloSharePercentage, row.expectedUlo);
        const issued = await request(h, a, `provider-${row.expectedUno}`);
        assert.equal(issued.data.unoSharePercentage, row.expectedUno);
        assert.equal(issued.data.uloSharePercentage, row.expectedUlo);
        assert.equal(issued.data.leaseCode, row.providerLease.leaseCode, "independently fixed provider readback, not a request echo");
        assert.equal(creates(h).find(write => write.body.licenseId === row.licenseId).body.sharePercentage, row.providerLease.sharePercentage);
        assert.equal(h.writes.find(write => write.path === LICENSE_PASS_SETTINGS_COMMAND.path && write.body.licenseId === row.licenseId).body.leaseDefaultSharePercentage, row.providerLease.sharePercentage);
        const activity = (await h.feature.ownerActivity(context, { widgetId: a.widgetId })).data;
        assert.equal(activity.allocations[0].unoSharePercentage, row.expectedUno);
        assert.equal(activity.allocations[0].uloSharePercentage, row.expectedUlo);
        assert.equal(activity.reservations[0].allocation.unoSharePercentage, row.expectedUno);
        assert.equal(activity.reservations[0].allocation.uloSharePercentage, row.expectedUlo);
        assert.equal((await h.store.readAllocation(activity.allocations[0].reservationId)).sharePercentage, row.providerLease.sharePercentage, "storage stays provider UNO");
      }
    } finally { h.close(); }
  });

  test(`${kind}: public and owner counts exclude a sibling pass before and after reservation`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Empty", 55, []);
      const b = await pass(h, "Sibling", 75, ["synthetic-0"]);
      assert.deepEqual([(await h.feature.publicWidget(a.widgetId, { origin: SITE })).data.availableCount, (await h.feature.publicWidget(a.widgetId, { origin: SITE })).data.available], [0, false]);
      assert.deepEqual([(await h.feature.publicWidget(b.widgetId, { origin: SITE })).data.availableCount, (await h.feature.publicWidget(b.widgetId, { origin: SITE })).data.available], [1, true]);
      assert.equal((await h.feature.ownerList(context, a.widgetId)).data.pool.available, 0);
      assert.equal((await h.feature.ownerList(context, b.widgetId)).data.pool.available, 1);
      await change(h, a, "add-pool", { licenseIds: ["synthetic-1"] });
      await h.feature.claim({ ...b, requestKey: "synthetic-sibling-reserved" }, { origin: SITE });
      assert.equal((await h.feature.publicWidget(a.widgetId, { origin: SITE })).data.availableCount, 1);
      assert.equal((await h.feature.publicWidget(a.widgetId, { origin: SITE })).data.available, true);
      assert.equal((await h.feature.publicWidget(b.widgetId, { origin: SITE })).data.availableCount, 0);
      assert.equal((await h.feature.publicWidget(b.widgetId, { origin: SITE })).data.available, false);
      assert.equal((await h.feature.ownerList(context, a.widgetId)).data.pool.reserved, 0);
      assert.equal((await h.feature.ownerList(context, b.widgetId)).data.pool.reserved, 1);
    } finally { h.close(); }
  });

  test(`${kind}: legacy HTTP issuance obeys the disabled gate and rate limiter without spending cap`, async () => {
    let limiterCalls = 0;
    const disabled = harness(kind, { disabled: true, rateLimit: () => { limiterCalls += 1; return true; } });
    try {
      const a = await pass(disabled, "Disabled", 55, ["synthetic-0", "synthetic-1", "synthetic-2"], { hardLimit: 3 });
      for (let i = 0; i < 3; i += 1) await assert.rejects(() => disabled.feature.claim({ ...a, requestKey: `synthetic-disabled-legacy-${i}` }, { origin: SITE, requirePolicy: true, clientKey: "legacy-client" }), e => e.code === "LICENSE_PASS_GENERATION_DISABLED");
      assert.equal(await disabled.store.countAdmissions(ACCOUNT, a.widgetId), 0);
      assert.equal((await disabled.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, 3);
      assert.equal(limiterCalls, 0);
      assert.equal(disabled.writes.length, 0);
      // Deliberate module-only reservation compatibility is separately opted in
      // by the default seam; it does not invoke any provider or HTTP route.
      await disabled.feature.claim({ ...a, requestKey: "synthetic-internal-reservation" }, { origin: SITE });
      assert.equal(await disabled.store.countAdmissions(ACCOUNT, a.widgetId), 1);
      assert.equal(disabled.writes.length, 0);
    } finally { disabled.close(); }
    const h = harness(kind, { rateLimit: ({ clientKey }) => { assert.equal(clientKey, "legacy-client"); return false; } });
    try {
      const a = await pass(h, "Limited", 55, ["synthetic-0"]);
      await assert.rejects(() => h.feature.claim({ ...a, requestKey: "synthetic-rate-limited-legacy" }, { origin: SITE, requirePolicy: true, clientKey: "legacy-client" }), e => e.code === "LICENSE_PASS_RATE_LIMITED");
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
      assert.equal(h.writes.length, 0);
    } finally { h.close(); }
  });

  test(`${kind}: legacy HTTP claim issues once and shares idempotency with the request route`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Legacy complete issuance", 75, ["synthetic-0", "synthetic-1"], { hardLimit: 1 });
      const body = { ...a, requestKey: "synthetic-legacy-complete-key" };
      const issued = await h.feature.claim(body, { origin: SITE, requirePolicy: true, clientKey: "legacy-issued" });
      assert.equal(creates(h).length, 1);
      const assigned = (await h.store.listReservations(ACCOUNT, { limit: 10, widgetId: a.widgetId }))[0];
      assert.equal(assigned.state, "assigned");
      assert.equal(issued.data.leaseCode, `SYNTHETIC-CODE-${creates(h)[0].body.licenseId}`);
      assert.equal((await h.store.readAllocation(assigned.reservationId)).state, "issued");
      assert.deepEqual((await h.second.request(body, { origin: SITE, clientKey: "request-replay" })).data, issued.data);
      assert.equal(creates(h).length, 1);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1);
      await assert.rejects(() => h.feature.claim({ ...a, requestKey: "synthetic-legacy-new-key" }, { origin: SITE, requirePolicy: true, clientKey: "legacy-second" }), e => e.code === "LICENSE_PASS_LIMIT_REACHED");
      assert.equal(creates(h).length, 1);
      assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, 1);
    } finally { h.close(); }
  });

  test(`${kind}: widget availability includes lifetime capacity, expiry, origins, pilot and write gate`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Descriptor capacity", 75, ["synthetic-0", "synthetic-1", "synthetic-2"], { hardLimit: 1, passExpiresAt: new Date(START + 1000).toISOString() });
      const descriptor = () => h.second.publicWidget(a.widgetId, { origin: SITE }).then(result => result.data);
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [true, 1]);
      for (const origin of [undefined, "https://foreign.example", "https://partner.example:8443", "http://partner.example"]) {
        const denied = (await h.second.publicWidget(a.widgetId, { origin })).data;
        assert.equal(denied.name, "Descriptor capacity");
        assert.deepEqual([denied.available, denied.availableCount], [false, 0]);
      }
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
      assert.equal(h.writes.length, 0);
      await request(h, a, "descriptor-exhausted");
      assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, 2);
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [false, 0]);
      await change(h, a, "save", { policy: { hardLimit: 3 } });
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [true, 2]);
      h.advance(1000);
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [false, 0]);
      await change(h, a, "save", { policy: { passExpiresAt: null, hardLimit: 0 } });
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [false, 0]);
      await change(h, a, "save", { policy: { hardLimit: 3, allowedOrigins: [] } });
      assert.deepEqual([(await descriptor()).available, (await descriptor()).availableCount], [false, 0]);
      await change(h, a, "save", { policy: { allowedOrigins: [SITE] } });
      h.env.NODEHUB_LICENSE_PASS_PILOT_TENANT = OTHER;
      assert.equal((await descriptor()).available, false);
    } finally { h.close(); }
    const disabled = harness(kind, { disabled: true });
    try {
      const a = await pass(disabled, "Descriptor disabled", 75, ["synthetic-0"]);
      assert.equal((await disabled.feature.publicWidget(a.widgetId, { origin: SITE })).data.available, false);
    } finally { disabled.close(); }
  });

  test(`${kind}: rotation during owner-session lookup rejects the original token before activation`, async () => {
    const entered = deferred(), resume = deferred();
    const h = harness(kind, { sessionLookup: async tenant => { entered.resolve(); await resume.promise; return sessionFor(tenant); } });
    let pending;
    try {
      const a = await pass(h, "Early rotation", 75, ["synthetic-0"]);
      pending = assert.rejects(() => request(h, a, "session-window"), e => e.code === "LICENSE_PASS_TOKEN_INVALID");
      await entered.promise;
      const rotated = await change(h, a, "publish");
      resume.resolve();
      await pending;
      assert.equal(h.writes.length, 0);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1);
      const held = (await h.store.listReservations(ACCOUNT, { limit: 10, widgetId: a.widgetId }))[0];
      assert.equal(held.updatedAt, held.createdAt, "stale token must not win the activation CAS");
      assert.equal((await request(h, { ...a, token: rotated.token }, "session-window", h.second)).data.unoSharePercentage, 75);
      assert.equal(creates(h).length, 1);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1);
    } finally { resume.resolve(); if (pending) await pending.catch(() => {}); h.close(); }
  });

  for (const failureStage of ["creating", "issued"]) test(`${kind}: late duplicate session failure cannot release or duplicate ${failureStage} activation`, async () => {
    const sessionEntered = deferred(), failSession = deferred(), createEntered = deferred(), completeCreate = deferred();
    let lookups = 0;
    const h = harness(kind, {
      sessionLookup: async tenant => { if (++lookups === 1) { sessionEntered.resolve(); await failSession.promise; throw new Error("synthetic session lookup failed"); } return sessionFor(tenant); },
      beforeCreate: async () => { createEntered.resolve(); await completeCreate.promise; },
    });
    let delayed, winner;
    try {
      const a = await pass(h, "Duplicate session", 75, ["synthetic-0"]);
      delayed = request(h, a, "same-key").then(data => ({ data }), error => ({ error }));
      await sessionEntered.promise;
      winner = request(h, a, "same-key", h.second).then(data => ({ data }), error => ({ error }));
      await createEntered.promise;
      let winnerResult;
      if (failureStage === "issued") { completeCreate.resolve(); winnerResult = (await winner).data; assert.ok(winnerResult); }
      failSession.resolve();
      const duplicateResult = await delayed;
      if (failureStage === "creating") assert.equal(duplicateResult.error?.code, "LICENSE_PASS_GENERATION_UNCONFIRMED");
      else assert.equal(duplicateResult.data?.data.leaseCode, winnerResult.data.leaseCode, "a same-key replay returns the already-assigned code");
      assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, 0);
      const allocation = (await h.store.listAllocations(ACCOUNT, { limit: 10, widgetId: a.widgetId }))[0];
      assert.equal(allocation.state, failureStage === "creating" ? "reserved" : "issued");
      await assert.rejects(() => request(h, a, "third-new-key"), e => e.code === "LICENSE_PASS_POOL_EMPTY");
      assert.equal(creates(h).length, 1);
      completeCreate.resolve();
      assert.ok((await winner).data, "the winning provider call must settle normally");
      assert.equal((await h.store.readAllocation(allocation.reservationId)).state, "issued");
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1);
    } finally { failSession.resolve(); completeCreate.resolve(); await Promise.allSettled([delayed,winner].filter(Boolean)); h.close(); }
  });

  test(`${kind}: session failure cleanup and activation CAS have one atomic winner`, async () => {
    for (const cleanupFirst of [true, false]) {
      const h = harness(kind);
      try {
        const a = await pass(h, "Cleanup CAS", 75, ["synthetic-0"]);
        const claimed = await h.feature.claim({ ...a, requestKey: "synthetic-cleanup-cas" }, { origin: SITE });
        const held = await h.store.readReservationById(claimed.data.passId);
        const updatedAt = new Date(START + 1).toISOString();
        const cleanup = () => h.store.releaseUnstartedReservation({ tenantId: ACCOUNT, entryId: held.entryId, reservationId: held.reservationId, reason: "PROVIDER_SESSION_UNAVAILABLE", updatedAt });
        const activation = () => h.secondStore.renewReservation({ reservationId: held.reservationId, expectedExpiresAt: held.expiresAt, expiresAt: new Date(Date.parse(held.expiresAt) + 60000).toISOString(), updatedAt });
        const results = await Promise.all(cleanupFirst ? [cleanup(), activation()] : [activation(), cleanup()]);
        assert.deepEqual(results, [true, false]);
        const current = await h.store.readReservationById(held.reservationId);
        assert.equal(current.state, cleanupFirst ? "released" : "reserved");
        assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, cleanupFirst ? 1 : 0);
        assert.equal((await h.store.readAllocation(held.reservationId)).state, cleanupFirst ? "failed_safe" : "reserved");
        if (cleanupFirst) assert.equal((await h.store.listJobs(ACCOUNT, { limit: 10, widgetId: a.widgetId }))[0].status, "refused");
      } finally { h.close(); }
    }
  });

  test(`${kind}: tenant session confusion and a pause or rotation during fresh verification cannot issue`, async () => {
    const foreign = harness(kind, { foreignSession: true });
    try {
      const a = await pass(foreign, "Session", 50, ["synthetic-0"]);
      await assert.rejects(() => request(foreign, a, "wrong-session"), e => e.code === "LICENSE_PASS_SESSION_INVALID");
      assert.equal(foreign.writes.length, 0);
    } finally { foreign.close(); }
    for (const mutation of [{ state: "closed" }, { tokenHash: "aa".repeat(32) }, { allowedOrigins: ["https://other.example"] }]) {
      const options = {};
      const h = harness(kind, options);
      try {
        const a = await pass(h, "Fresh policy", 50, ["synthetic-0"]);
        options.afterOwnedRead = async () => {
          const current = await h.store.readConfigByWidget(a.widgetId);
          await h.store.writeDefinition({ ...current, ...mutation }, current.revision);
        };
        await assert.rejects(() => request(h, a, "policy-changed"));
        assert.equal(h.writes.length, 0);
      } finally { h.close(); }
    }
  });
  test(`${kind}: two independent pools/splits, immutable terms, account isolation and strict settings`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Partner A", 75, ["synthetic-0"]);
      const b = await pass(h, "Partner B", 30, ["synthetic-1"]);
      assert.equal((await h.feature.ownerList(context)).data.passes.length, 2);
      const claimed = await h.feature.claim({ ...a, requestKey: "synthetic-request-original" }, { origin: SITE });
      await change(h, a, "save", { leaseTerms: { sharePercentage: 40 } });
      const issued = await request(h, a, "original");
      assert.equal(issued.data.uloSharePercentage, 25);
      assert.equal(issued.data.unoSharePercentage, 75);
      assert.equal((await h.store.readReservationById(claimed.data.passId)).termsSnapshot.durationMonths, 3);
      assert.equal((await request(h, b, "other")).data.uloSharePercentage, 70);
      assert.deepEqual(creates(h).map(write => write.body.licenseId).sort(), ["synthetic-0", "synthetic-1"]);
      assert.deepEqual((await request(h, a, "original")).data, issued.data);
      assert.equal(creates(h).length, 2);
      assert.equal((await h.feature.ownerActivity(context, { widgetId: a.widgetId })).data.allocations.length, 1);
      assert.deepEqual((await h.feature.ownerList({ tenantId: OTHER })).data.passes, []);
      await assert.rejects(() => h.feature.ownerList({ tenantId: OTHER }, a.widgetId), e => e.status === 404);
      await assert.rejects(() => h.feature.ownerPassUpdate({ tenantId: OTHER }, { widgetId: a.widgetId, action: "close", expectedRevision: 1 }), e => e.status === 404);
      await assert.rejects(() => h.feature.ownerList({}), e => e.status === 401);
      await assert.rejects(() => h.feature.ownerPassUpdate(context, { action: "create", tenantId: OTHER }), e => e.status === 400);
      await assert.rejects(() => request(h, { widgetId: b.widgetId, token: a.token }, "confused"), e => e.code === "LICENSE_PASS_TOKEN_INVALID");
      for (const sharePercentage of [-1, 101, 1.5, null, "50"]) await assert.rejects(() => change(h, a, "save", { leaseTerms: { sharePercentage } }), e => e.status === 400);
      await assert.rejects(() => change(h, a, "save", { policy: { allowedOrigins: ["https://partner.example/path"] } }), e => e.code === "LICENSE_PASS_DOMAINS_INVALID");
    } finally { h.close(); }
  });

  test(`${kind}: exclusive pools reject duplicate membership races and allow safe removal`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "A", 30, []);
      const b = await pass(h, "B", 80, []);
      const outcomes = await Promise.all([change(h, a, "add-pool", { licenseIds: ["synthetic-0"] }), change(h, b, "add-pool", { licenseIds: ["synthetic-0"] }, h.second)]);
      assert.equal(outcomes.flatMap(row => row.poolResult).filter(row => row.outcome === "conflict").length, 1);
      assert.equal(outcomes.flatMap(row => row.rejected).filter(row => row.reason === "POOL_CONFLICT").length, 1, "the portal must receive an explicit conflict reason");
      assert.equal((await h.store.countPool(ACCOUNT)).total, 1);
      const entry = (await h.store.listPool(ACCOUNT))[0];
      const winner = entry.widgetId === a.widgetId ? a : b;
      const loser = entry.widgetId === a.widgetId ? b : a;
      assert.equal((await change(h, loser, "remove-pool", { entryIds: [entry.entryId] })).poolResult.refused.length, 1);
      await change(h, winner, "remove-pool", { entryIds: [entry.entryId] });
      assert.equal((await change(h, loser, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome === "conflict", false);
      await request(h, loser, "winner");
      assert.equal((await change(h, loser, "remove-pool", { entryIds: [entry.entryId] })).poolResult.refused.length, 1);
      assert.equal((await change(h, winner, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome, "conflict");
    } finally { h.close(); }
  });

  test(`${kind}: cross-isolate budget and same-key activation have one durable winner`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Capped", 50, Array.from({ length: 12 }, (_, i) => `synthetic-${i}`), { hardLimit: 2 });
      const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => request(h, a, `cap-${i}`, i % 2 ? h.second : h.feature)));
      assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 2);
      assert.equal(creates(h).length, 2);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 2);
      await assert.rejects(() => request(h, a, "exhausted", h.second), e => e.code === "LICENSE_PASS_LIMIT_REACHED");
      const b = await pass(h, "Same key", 65, ["synthetic-20"]);
      const duplicate = await Promise.allSettled([request(h, b, "same", h.feature), request(h, b, "same", h.second)]);
      assert.ok(duplicate.some(row => row.status === "fulfilled"));
      assert.equal(creates(h).filter(write => write.body.licenseId === "synthetic-20").length, 1);
      assert.equal(await h.store.countAdmissions(ACCOUNT, b.widgetId), 1);
      await request(h, b, "same", h.second);
      assert.equal(creates(h).length, 3);
    } finally { h.close(); }
  });

  test(`${kind}: domain, expiry, pilot, rotation and pause fail before writes`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Restricted", 50, ["synthetic-0"]);
      for (const origin of [undefined, "null", "https://evil.example", "https://partner.example.evil", "http://partner.example"]) await assert.rejects(() => request(h, a, `origin-${String(origin)}`, h.feature, origin ?? ""), e => e.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED");
      await change(h, a, "close");
      await assert.rejects(() => request(h, a, "paused"), e => e.code === "LICENSE_PASS_WIDGET_CLOSED");
      const rotated = await change(h, a, "publish");
      assert.equal(rotated.widget.state, "closed");
      await change(h, a, "open");
      await assert.rejects(() => request(h, a, "old-token"), e => e.code === "LICENSE_PASS_TOKEN_INVALID");
      h.env.NODEHUB_LICENSE_PASS_PILOT_TENANT = `${ACCOUNT},${OTHER}`;
      await assert.rejects(() => request(h, { ...a, token: rotated.token }, "pilot"), e => e.code === "LICENSE_PASS_PILOT_NOT_ALLOWED");
      h.env.NODEHUB_LICENSE_PASS_PILOT_TENANT = ACCOUNT;
      await change(h, a, "save", { policy: { passExpiresAt: new Date(START + 1000).toISOString() } });
      h.advance(1001);
      await assert.rejects(() => request(h, { ...a, token: rotated.token }, "expired"), e => e.code === "LICENSE_PASS_EXPIRED");
      assert.equal(h.writes.length, 0);
      assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 0);
    } finally { h.close(); }
  });

  test(`${kind}: fresh flags/transit/ownership and uncertain outcomes never recycle`, async () => {
    for (const field of ["flagged", "inTransit", "isBound", "isLeased", "ownerWalletAddress", "unknownFlags", "missingTarget", "readError"]) {
      let unavailableRead = false;
      const h = harness(kind, { afterOwnedRead: () => { if (unavailableRead) throw new Error("SYNTHETIC_TARGET_READ_UNAVAILABLE"); } });
      try {
        const a = await pass(h, "Fresh", 50, ["synthetic-0"], { hardLimit: 2 });
        h.advance(1); await change(h, a, "add-pool", { licenseIds: ["synthetic-1"] });
        if (field === "unknownFlags") delete h.rows.get("synthetic-0").flagged;
        else if (field === "missingTarget") h.rows.delete("synthetic-0");
        else if (field === "readError") unavailableRead = true;
        else h.rows.get("synthetic-0")[field] = field === "ownerWalletAddress" ? "0xbbbb" : true;
        await assert.rejects(() => request(h, a, field));
        unavailableRead = false;
        assert.equal(h.writes.length, 0);
        const failedRows = await h.store.listPool(ACCOUNT, { widgetId: a.widgetId });
        assert.equal(failedRows.find(row => row.licenseId === "synthetic-0").state, "disabled");
        assert.equal(failedRows.find(row => row.licenseId === "synthetic-1").state, "available");
        assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1);
        await assert.rejects(() => request(h, a, field, h.second));
        assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 1, "failed request replay cannot admit again");
        const healthy = await request(h, a, `${field}-healthy`, h.second);
        assert.equal(healthy.data.leaseCode, "SYNTHETIC-CODE-synthetic-1");
        assert.equal(creates(h).length, 1); assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 2);
        assert.equal((await h.store.listPool(ACCOUNT)).find(row => row.licenseId === "synthetic-0").state, "disabled");
        h.rows.set("synthetic-0", { id: "synthetic-0", ownerWalletAddress: OWNER_WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false });
        assert.ok(["revived", "refreshed"].includes((await change(h, a, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome));
        assert.equal((await h.store.listPool(ACCOUNT)).find(row => row.licenseId === "synthetic-0").state, "available", "only an explicit fresh owner action restores the target");
        assert.equal(await h.store.countAdmissions(ACCOUNT, a.widgetId), 2, "restoring eligibility cannot reset the lifetime cap");
      } finally { h.close(); }
    }
    const h = harness(kind, { uncertain: true });
    try {
      const a = await pass(h, "Uncertain", 50, ["synthetic-0"], { hardLimit: 1 });
      await assert.rejects(() => request(h, a, "uncertain"), e => e.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
      h.advance(60 * 60 * 1000);
      await h.store.expireReservations(new Date(START + 60 * 60 * 1000).toISOString());
      await assert.rejects(() => request(h, a, "uncertain", h.second));
      assert.equal(creates(h).length, 1);
      assert.equal((await h.store.countPool(ACCOUNT)).disabled, 1);
      assert.equal((await change(h, a, "add-pool", { licenseIds: ["synthetic-0"] })).poolResult[0].outcome, "conflict");
    } finally { h.close(); }
  });

  test(`${kind}: stale edits and a crash during activation remain fail closed`, async () => {
    const h = harness(kind);
    try {
      const a = await pass(h, "Edits", 35, ["synthetic-0"]);
      const current = (await h.feature.ownerList(context, a.widgetId)).data.widget;
      const updates = await Promise.allSettled([h.feature.ownerPassUpdate(context, { action: "save", widgetId: a.widgetId, expectedRevision: current.revision, name: "First" }), h.second.ownerPassUpdate(context, { action: "save", widgetId: a.widgetId, expectedRevision: current.revision, name: "Second" })]);
      assert.equal(updates.filter(row => row.status === "fulfilled").length, 1);
      await assert.rejects(() => h.feature.ownerPassUpdate(context, { action: "close", widgetId: a.widgetId, expectedRevision: current.revision }), e => e.code === "LICENSE_PASS_EDIT_CONFLICT");
      const claim = await h.feature.claim({ ...a, requestKey: "synthetic-crash-request" }, { origin: SITE });
      const held = await h.store.readReservationById(claim.data.passId);
      await h.store.renewReservation({ reservationId: held.reservationId, expectedExpiresAt: held.expiresAt, expiresAt: new Date(START + 30 * 60000).toISOString(), updatedAt: new Date(START + 1).toISOString() });
      await h.store.expireReservations(new Date(START + 31 * 60000).toISOString());
      assert.equal((await h.store.readAllocation(held.reservationId)).state, "ambiguous");
      assert.equal((await h.store.countPool(ACCOUNT)).available, 0);
    } finally { h.close(); }
  });
}

test("D1 unstarted cleanup rolls back pool, reservation, allocation and job on a transaction failure", async () => {
  const h = harness("d1");
  try {
    const a = await pass(h, "Cleanup rollback", 75, ["synthetic-0"]);
    const claim = await h.feature.claim({ ...a, requestKey: "synthetic-cleanup-rollback" }, { origin: SITE });
    const held = await h.store.readReservationById(claim.data.passId);
    const failingStore = createD1LicensePassStore({ db: {
      prepare: h.db.prepare,
      batch: statements => h.db.batch([statements[0], statements[1], h.db.prepare("UPDATE license_pass_allocations SET state = 'invalid_state' WHERE reservation_id = ?").bind(held.reservationId), statements[3]]),
    }, storageKey: "5b".repeat(32) });
    const cleanup = { tenantId: ACCOUNT, entryId: held.entryId, reservationId: held.reservationId, reason: "PROVIDER_SESSION_UNAVAILABLE", updatedAt: new Date(START + 1).toISOString() };
    await assert.rejects(() => failingStore.releaseUnstartedReservation(cleanup), /CHECK constraint failed/);
    assert.equal((await h.store.readReservationById(held.reservationId)).state, "reserved");
    assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).reserved, 1);
    assert.equal((await h.store.readAllocation(held.reservationId)).state, "reserved");
    assert.equal((await h.store.listJobs(ACCOUNT, { limit: 10, widgetId: a.widgetId }))[0].status, "queued");
    assert.equal(await h.store.releaseUnstartedReservation(cleanup), true);
    assert.equal((await h.store.countPool(ACCOUNT, { widgetId: a.widgetId })).available, 1);
  } finally { h.close(); }
});

test("legacy migration preserves hashes, terms and rollback tables but pauses imported passes", async () => {
  const db = createSqliteD1();
  try {
    const migrations = readMigrations();
    db.exec(migrations.filter(row => row.name < "0016").map(row => row.sql).join("\n"));
    db.exec(`INSERT INTO license_pass_configs (tenant_id,widget_id,name,terms,state,token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on) VALUES ('acct_legacy','widget_legacy','Legacy','Terms','open','${"ab".repeat(32)}','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z',35,4,60,0)`);
    const at = new Date(START).toISOString();
    const cipher = await sealString(await deriveStorageKey(parseStorageKey("5b".repeat(32)), "license-pass"), "SYNTHETIC-LEGACY-CODE", "license-pass:lease-code:acct_legacy:reservation_legacy");
    await db.prepare("INSERT INTO license_pass_pool (tenant_id,entry_id,license_id,lease_state,state,added_at,updated_at) VALUES ('acct_legacy','entry_legacy','synthetic-legacy','not_leased','assigned',?,?)").bind(at, at).run();
    await db.prepare("INSERT INTO license_pass_reservations (tenant_id,reservation_id,widget_id,entry_id,license_id,claim_hash,state,lease_code,created_at,expires_at,updated_at) VALUES ('acct_legacy','reservation_legacy','widget_legacy','entry_legacy','synthetic-legacy',?,'assigned',?,?,?,?)").bind("cd".repeat(32), cipher, at, new Date(START + 60000).toISOString(), at).run();
    await db.prepare("INSERT INTO license_pass_allocations (tenant_id,reservation_id,state,reason,share_percentage,min_uptime_percentage,created_at,updated_at) VALUES ('acct_legacy','reservation_legacy','issued','READBACK_CONFIRMED',20,75,?,?)").bind(at, at).run();
    db.exec(migrations.find(row => row.name.startsWith("0016")).sql);
    const store = createD1LicensePassStore({ db, storageKey: "5b".repeat(32) });
    const imported = await store.readConfig("acct_legacy");
    assert.equal(imported.state, "closed");
    assert.equal(imported.hardLimit, 0);
    assert.deepEqual(imported.allowedOrigins, []);
    assert.equal(imported.tokenHash, "ab".repeat(32));
    assert.equal(imported.sharePercentage, 35);
    assert.equal((await store.listPool("acct_legacy", { widgetId: "widget_legacy" }))[0].widgetId, "widget_legacy");
    assert.equal((await store.readReservationById("reservation_legacy")).leaseCode, "SYNTHETIC-LEGACY-CODE");
    assert.equal((await store.readAllocation("reservation_legacy")).sharePercentage, 20, "historical issued terms stay authoritative");
    assert.equal((await db.prepare("SELECT lease_code FROM license_pass_reservations WHERE reservation_id='reservation_legacy'").first()).lease_code, cipher, "migration and rollback retain the exact encrypted code");
    await store.writeDefinition({ ...imported, sharePercentage: 70 }, imported.revision);
    assert.equal((await db.prepare("SELECT share_percentage FROM license_pass_configs WHERE tenant_id='acct_legacy'").first()).share_percentage, 35, "old single-pass rollback projection stays frozen after v2 edits");
    assert.equal((await db.prepare("SELECT state FROM license_pass_configs WHERE tenant_id = 'acct_legacy'").first()).state, "open", "rollback config remains intact; source gate must stay off during rollback");
    assert.equal((await db.prepare("PRAGMA integrity_check").first()).integrity_check, "ok");
  } finally { db.close(); }
});

for (const kind of ["memory", "d1"]) {
  test(`${kind}: interrupted activation quarantines atomically and concurrent readback never creates again`, async () => {
    const h = harness(kind);
    try {
      const p = await pass(h, "Interrupted", 45, ["synthetic-0"], { hardLimit: 1 });
      const claim = await h.feature.claim({ ...p, requestKey: "synthetic-interrupted-key" }, { origin: SITE });
      const id = claim.data.passId;
      const reserved = await h.store.readReservationById(id);
      h.advance(1);
      const activeAt = new Date(START + 1).toISOString();
      assert.equal(await h.store.renewReservation({ reservationId: id, expectedExpiresAt: reserved.expiresAt, expiresAt: new Date(START + 30 * 60000).toISOString(), updatedAt: activeAt }), true);
      await assert.rejects(() => h.feature.ownerReconcile(context, { reservationId: id }), e => e.code === "LICENSE_PASS_RECONCILE_NOT_REQUIRED");
      assert.equal((await h.feature.ownerActivity(context, {})).data.allocations[0].canReconcile, false);
      h.advance(8 * 60000);
      assert.equal((await h.feature.ownerActivity(context, {})).data.allocations[0].canReconcile, true);
      await change(h, p, "close");
      const results = await Promise.all([h.feature.ownerReconcile(context, { reservationId: id }), h.second.ownerReconcile(context, { reservationId: id })]);
      assert.ok(results.every(r => r.data.state === "ambiguous"));
      assert.equal((await h.store.readReservationById(id)).state, "released");
      assert.equal((await h.store.listPool(ACCOUNT))[0].state, "disabled");
      assert.equal((await h.store.listJobs(ACCOUNT, { limit: 10 }))[0].status, "refused");
      assert.equal(h.writes.length, 0);
      // A later authoritative readback can settle the original admission.
      h.leases.set("synthetic-0", { licenseId: "synthetic-0", leaseCode: "SYNTHETIC-RECOVERED", sharePercentage: 45, minUptimePercentage: 60, startAt: new Date(START).toISOString(), endAt: new Date(START + 30 * 86400000).toISOString() });
      const recovered = await Promise.all([h.feature.ownerReconcile(context, { reservationId: id }), h.second.ownerReconcile(context, { reservationId: id })]);
      assert.ok(recovered.every(r => r.data.state === "issued"));
      assert.equal((await h.store.readReservationById(id)).leaseCode, "SYNTHETIC-RECOVERED");
      assert.equal(await h.store.countAdmissions(ACCOUNT, p.widgetId), 1);
      assert.equal((await h.store.listAllocations(ACCOUNT, { limit: 10 })).length, 1);
      assert.equal(h.writes.length, 0);
      assert.equal(await h.store.updateReservation({ reservationId: id, state: "released", leaseCode: null, updatedAt: new Date(START + 9 * 60000).toISOString() }), false);
      assert.equal(await h.store.updateAllocation({ tenantId: ACCOUNT, reservationId: id, state: "ambiguous", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: new Date(START + 9 * 60000).toISOString() }), false);
      assert.equal((await h.store.readReservationById(id)).leaseCode, "SYNTHETIC-RECOVERED");
    } finally { h.close(); }
  });

  test(`${kind}: quarantine fences a suspended activation before provider create`, async () => {
    const entered = deferred(); const release = deferred(); let armed = false; let suspended = false;
    const h = harness(kind, { afterOwnedRead: async () => { if (armed && !suspended) { suspended = true; entered.resolve(); await release.promise; } } });
    try {
      const p = await pass(h, "Suspended", 45, ["synthetic-0"], { hardLimit: 1 });
      armed = true;
      const pending = request(h, p, "suspended");
      const rejected = assert.rejects(pending, e => ["LICENSE_PASS_GENERATION_FAILED", "LICENSE_PASS_GENERATION_UNCONFIRMED"].includes(e.code));
      await entered.promise;
      const [reservation] = await h.store.listReservations(ACCOUNT, { limit: 10 });
      h.advance(8 * 60000 + 1);
      assert.equal((await h.second.ownerReconcile(context, { reservationId: reservation.reservationId })).data.state, "ambiguous");
      release.resolve(); await rejected;
      assert.equal(creates(h).length, 0);
      assert.equal(h.writes.length, 0);
      assert.equal((await h.store.readAllocation(reservation.reservationId)).state, "ambiguous");
      assert.equal((await h.store.listPool(ACCOUNT))[0].state, "disabled");
      assert.equal(await h.store.countAdmissions(ACCOUNT, p.widgetId), 1);
    } finally { release.resolve(); h.close(); }
  });
}

for (const kind of ["memory", "d1"]) test(`${kind}: provider completion after quarantine preserves one admission and only readback settles it`, async () => {
  const entered = deferred(); const release = deferred();
  const h = harness(kind, { beforeCreate: async () => { entered.resolve(); await release.promise; } });
  try {
    const p = await pass(h, "Late create", 45, ["synthetic-0"], { hardLimit: 1 });
    const pending = request(h, p, "late-create");
    const rejected = assert.rejects(pending, e => e.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    await entered.promise;
    const [r] = await h.store.listReservations(ACCOUNT, { limit: 10 });
    h.advance(8 * 60000 + 1);
    assert.equal((await h.second.ownerReconcile(context, { reservationId: r.reservationId })).data.state, "ambiguous");
    release.resolve(); await rejected;
    assert.equal(creates(h).length, 1);
    assert.equal((await h.store.readReservationById(r.reservationId)).state, "released");
    assert.equal((await h.second.ownerReconcile(context, { reservationId: r.reservationId })).data.state, "issued");
    assert.equal(await h.store.countAdmissions(ACCOUNT, p.widgetId), 1);
    assert.equal(creates(h).length, 1);
    await assert.rejects(() => request(h, p, "different-key"), e => e.code === "LICENSE_PASS_LIMIT_REACHED");
    assert.equal(creates(h).length, 1);
  } finally { release.resolve(); h.close(); }
});

test("D1 quarantine rejects stale observations and rolls every state back on failure", async () => {
  const h = harness("d1");
  try {
    const p = await pass(h, "Quarantine rollback", 45, ["synthetic-0"]);
    const claim = await h.feature.claim({ ...p, requestKey: "synthetic-quarantine-rollback" }, { origin: SITE });
    const r = await h.store.readReservationById(claim.data.passId);
    const active = new Date(START + 1).toISOString();
    const args = { tenantId: ACCOUNT, reservationId: r.reservationId, expectedUpdatedAt: active, staleBefore: new Date(START + 2).toISOString(), updatedAt: new Date(START + 8 * 60000 + 2).toISOString() };
    assert.equal(await h.store.quarantineInterruptedReservation({ ...args, expectedUpdatedAt: r.updatedAt }), false, "unstarted reservation cannot be quarantined");
    await h.store.renewReservation({ reservationId: r.reservationId, expectedExpiresAt: r.expiresAt, expiresAt: new Date(START + 30 * 60000).toISOString(), updatedAt: active });
    assert.equal(await h.store.quarantineInterruptedReservation({ ...args, tenantId: OTHER }), false);
    assert.equal(await h.store.quarantineInterruptedReservation({ ...args, expectedUpdatedAt: r.updatedAt }), false);
    const failing = createD1LicensePassStore({ db: { prepare: h.db.prepare, batch: statements => h.db.batch([statements[0], statements[1], h.db.prepare("UPDATE license_pass_allocations SET state = 'invalid_state' WHERE reservation_id = ?").bind(r.reservationId), statements[3]]) }, storageKey: "5b".repeat(32) });
    await assert.rejects(() => failing.quarantineInterruptedReservation(args), /CHECK constraint failed/);
    assert.equal((await h.store.readReservationById(r.reservationId)).state, "reserved");
    assert.equal((await h.store.readAllocation(r.reservationId)).state, "reserved");
    assert.equal((await h.store.listPool(ACCOUNT))[0].state, "reserved");
    assert.equal((await h.store.listJobs(ACCOUNT, { limit: 10 }))[0].status, "queued");
    const outcomes = await Promise.all([h.store.quarantineInterruptedReservation(args), h.secondStore.quarantineInterruptedReservation(args)]);
    assert.equal(outcomes.filter(Boolean).length, 1);
  } finally { h.close(); }
});

for (const kind of ["memory", "d1"]) test(`${kind}: quarantine during suspended command configuration prevents dispatch`, async () => {
  const entered = deferred(); const release = deferred(); let armed = false; let suspend = false;
  const h = harness(kind, { afterOwnedRead: async () => { if (armed) suspend = true; } });
  try {
    const p = await pass(h, "Config suspension", 45, ["synthetic-0"]);
    const feature = h.makeFeature({ ...h.store, readConfigByWidget: async id => {
      const config = await h.store.readConfigByWidget(id);
      if (suspend) { suspend = false; entered.resolve(); await release.promise; }
      return config;
    } });
    armed = true;
    const pending = request(h, p, "config-suspension", feature);
    const rejected = assert.rejects(pending, e => ["LICENSE_PASS_GENERATION_FAILED", "LICENSE_PASS_GENERATION_UNCONFIRMED"].includes(e.code));
    await entered.promise;
    const [r] = await h.store.listReservations(ACCOUNT, { limit: 10 });
    h.advance(8 * 60000 + 1);
    assert.equal((await h.second.ownerReconcile(context, { reservationId: r.reservationId })).data.state, "ambiguous");
    release.resolve(); await rejected;
    assert.equal(h.writes.length, 0);
    assert.equal((await h.store.readAllocation(r.reservationId)).state, "ambiguous");
  } finally { release.resolve(); h.close(); }
});

test("owner License Pass routes reject a tenant member whose wallet is not the directory owner", async () => {
  const h = harness("memory", { sessionOverride: () => ({ ...sessionFor(ACCOUNT), subjectId: "member-subject" }) });
  try {
    await assert.rejects(() => h.feature.ownerConfig(context), error => error.code === "LICENSE_PASS_OWNER_REQUIRED" && error.status === 403);
    assert.equal(await h.store.readConfig(ACCOUNT), null);
  } finally { h.close(); }
});

test("a caller-supplied tenant and wallet cannot move an anonymous claim out of its configured tenant", async () => {
  const h = harness("memory");
  try {
    const p = await pass(h, "Forged scope", 45, ["synthetic-0"]);
    const claim = await h.feature.claim({ ...p, tenantId: OTHER, walletAddress: OTHER_WALLET, requestKey: "forged-tenant-scope-key" }, { origin: SITE });
    assert.equal((await h.store.readReservationByIdForTenant({ tenantId: ACCOUNT, reservationId: claim.data.passId })).tenantId, ACCOUNT);
    assert.equal(await h.store.readReservationByIdForTenant({ tenantId: OTHER, reservationId: claim.data.passId }), null);
  } finally { h.close(); }
});

test("an owner-mismatched provider session is refused before either provider write", async () => {
  const h = harness("memory", { sessionLookup: async tenantId => ({ ...sessionFor(tenantId), subjectId: "foreign-subject", walletAddress: OTHER_WALLET }) });
  try {
    const p = await pass(h, "Foreign provider session", 45, ["synthetic-0"]);
    await assert.rejects(() => request(h, p, "foreign-provider-session"), error => error.code === "LICENSE_PASS_SESSION_INVALID");
    assert.equal(h.writes.length, 0);
    assert.equal(creates(h).length, 0);
  } finally { h.close(); }
});

test("ownership loss after settings write is rechecked before provider CREATE", async () => {
  const h = harness("memory", { afterSettings: async () => { h.rows.get("synthetic-0").ownerWalletAddress = OTHER_WALLET; } });
  try {
    const p = await pass(h, "Ownership race", 45, ["synthetic-0"]);
    await assert.rejects(() => request(h, p, "ownership-race"), error => ["LICENSE_PASS_GENERATION_UNCONFIRMED", "LICENSE_PASS_GENERATION_FAILED"].includes(error.code));
    assert.equal(h.writes.filter(write => write.path === LICENSE_PASS_SETTINGS_COMMAND.path).length, 1);
    assert.equal(creates(h).length, 0);
  } finally { h.close(); }
});

test("policy-version-two pool admission rejects missing owner, status, or transit facts", async () => {
  const h = harness("memory");
  try {
    h.rows.get("synthetic-0").flagged = undefined;
    const p = await pass(h, "Unknown facts", 45, ["synthetic-0"]);
    assert.equal((await h.store.countPool(ACCOUNT, { widgetId: p.widgetId })).total, 0);
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("tenant identity resolution is mandatory in production and fails closed before pass admission", async () => {
  const store = createInMemoryLicensePassStore();
  const feature = createLicensePass({
    store,
    env: { NODE_ENV: "production" },
    sessions: { requireSession: async () => sessionFor(ACCOUNT) },
    readOwnedLicenses: async () => [],
  });
  await assert.rejects(() => feature.ownerConfig(context), error => error.code === "LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE" && error.status === 503);
  assert.equal(await store.readConfig(ACCOUNT), null);
});

const READY_POOL_ENV = {
  NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
  NODEHUB_LICENSE_PASS_ISSUING: "1",
  UNETWORK_LIVE_MUTATIONS: "1",
};

const EXISTING_STOCK_ENV = { ...READY_POOL_ENV, NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: "1" };
function seedExisting(h, id, patch = {}) {
  h.rows.set(id, { ...h.rows.get(id), leaseState: "awaiting_claim" });
  h.leases.set(id, { licenseId: id, leaseCode: `SYNTHETIC-EXISTING-${id}`, startAt: new Date(START).toISOString(), endAt: new Date(START + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50, ...patch });
}

test("d1: existing stock preserves codes and terms with no provider session or catalog on checkout", async () => {
  let providerAllowed = true;
  const h = harness("d1", { licenseCount: 3, env: EXISTING_STOCK_ENV, sessionLookup: tenant => {
    assert.ok(providerAllowed, "checkout cannot open a provider session"); return sessionFor(tenant);
  }, readPublishedInventoryGeneration: async () => { throw Error("no catalog reads on a stocked claim"); } });
  try {
    const opened = await walletPass(h, { inventoryLimit: 3 });
    for (const id of ["synthetic-0", "synthetic-1"]) seedExisting(h, id);
    h.leases.get("synthetic-0").minUptimePercentage = 60;
    h.rows.get("synthetic-0").nodeId = "synthetic-historical-node";
    delete h.rows.get("synthetic-0").leaseState;
    const original = structuredClone([...h.leases.entries()]);
    const stocked = await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0", "synthetic-1"], exclusiveStock: true });
    assert.deepEqual(stocked.stockResult, { imported: 2, verified: 0, rejected: [] });
    assert.equal(stocked.pool.available, 2);
    assert.equal(stocked.existingCodesOnly, true);
    assert.equal((await h.feature.publicWidget(opened.widget.widgetId, { origin: SITE })).data.availableCount, 2);
    const reverified = await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0", "synthetic-1"], exclusiveStock: true });
    assert.deepEqual(reverified.stockResult, { imported: 0, verified: 2, rejected: [] });
    providerAllowed = false;
    const first = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "existing-fast");
    assert.ok(["SYNTHETIC-EXISTING-synthetic-0", "SYNTHETIC-EXISTING-synthetic-1"].includes(first.data.leaseCode));
    assert.equal(first.data.leaseEndsAt, h.leases.get("synthetic-0").endAt);
    assert.equal(first.data.minimumUptimePercentage, [...h.leases.values()].find(lease => lease.leaseCode === first.data.leaseCode).minUptimePercentage);
    const replay = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "existing-fast");
    assert.deepEqual(replay.data, first.data);
    const [left, right] = await Promise.allSettled([
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "existing-left"),
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "existing-right"),
    ]);
    assert.equal([left, right].filter(result => result.status === "fulfilled").length, 1);
    assert.notEqual([left, right].find(result => result.status === "fulfilled").value.data.leaseCode, first.data.leaseCode);
    assert.ok([first.data, [left, right].find(result => result.status === "fulfilled").value.data].some(data => data.minimumUptimePercentage === 60), "the original per-license uptime is returned unchanged");
    await assert.rejects(() => request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "existing-empty"), error => error.code === "LICENSE_PASS_POOL_EMPTY");
    assert.deepEqual([...h.leases.entries()], original);
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("d1: existing stock rejects assigned, unknown, mismatched, and shared inventory without writes", async () => {
  const h = harness("d1", { licenseCount: 5, env: EXISTING_STOCK_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 5 });
    for (let i = 0; i < 5; i++) seedExisting(h, `synthetic-${i}`);
    h.rows.get("synthetic-0").leaseUserId = "synthetic-active-ulo";
    h.rows.get("synthetic-1").nodeId = "synthetic-device";
    h.rows.get("synthetic-1").isBound = true;
    h.rows.get("synthetic-2").flagged = undefined;
    h.leases.get("synthetic-3").sharePercentage = 50;
    await assert.rejects(() => change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-4"] }), error => error.code === "LICENSE_PASS_EXCLUSIVE_STOCK_REQUIRED");
    const result = await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0", "synthetic-1", "synthetic-2", "synthetic-3", "synthetic-4"], exclusiveStock: true });
    assert.equal(result.stockResult.imported, 1);
    assert.equal(result.rejected.length, 4);
    assert.equal(h.writes.length, 0);
    assert.equal((await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: opened.widget.widgetId })), 1);
  } finally { h.close(); }
});

test("d1: stock contention retries another code without generating a replacement", async () => {
  const h = harness("d1", { licenseCount: 2, env: EXISTING_STOCK_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    for (const id of ["synthetic-0", "synthetic-1"]) seedExisting(h, id);
    await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0", "synthetic-1"], exclusiveStock: true });
    const results = await Promise.all([request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "two-left"), request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "two-right")]);
    assert.equal(new Set(results.map(result => result.data.leaseCode)).size, 2);
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("d1: the stock response keeps origin, token, owner, pause and freeze checks", async () => {
  let changedOwner = false;
  const h = harness("d1", { licenseCount: 1, env: EXISTING_STOCK_ENV, ownerResolver: tenantId => ({ tenantId, subjectId: changedOwner ? "different-owner" : `owner-${tenantId}`, walletAddress: OWNER_WALLET }) });
  try {
    const opened = await walletPass(h, { inventoryLimit: 1 }); seedExisting(h, "synthetic-0");
    await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0"], exclusiveStock: true });
    const p = { widgetId: opened.widget.widgetId, token: opened.token };
    await assert.rejects(() => request(h, { ...p, token: "wrong-token-that-is-long-enough" }, "bad-token"), error => error.code === "LICENSE_PASS_TOKEN_INVALID");
    await assert.rejects(() => request(h, p, "bad-origin", h.feature, "https://wrong.example"), error => error.code === "LICENSE_PASS_DOMAIN_NOT_ALLOWED");
    changedOwner = true;
    await assert.rejects(() => request(h, p, "bad-owner"), error => error.code === "LICENSE_PASS_OWNER_REQUIRED");
    changedOwner = false; h.env.NODEHUB_LICENSE_PASS_WRITES_FROZEN = "1";
    await assert.rejects(() => request(h, p, "frozen"), error => error.code === "LICENSE_PASS_GENERATION_DISABLED");
    h.env.NODEHUB_LICENSE_PASS_WRITES_FROZEN = "0";
    await change(h, opened.widget, "close");
    await assert.rejects(() => request(h, p, "paused"), error => error.code === "LICENSE_PASS_WIDGET_CLOSED");
    assert.equal(await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: opened.widget.widgetId }), 1);
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("d1: a token rotated at the stock commit boundary cannot authorize assignment", async () => {
  const h = harness("d1", { licenseCount: 1, env: EXISTING_STOCK_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 1 }); seedExisting(h, "synthetic-0");
    await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0"], exclusiveStock: true });
    const claim = h.store.claimReadyLease;
    h.store.claimReadyLease = async input => { await change(h, opened.widget, "publish"); return claim(input); };
    await assert.rejects(() => request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "rotated-at-commit"), error => error.code === "LICENSE_PASS_BUSY");
    assert.equal((await h.store.listReservations(ACCOUNT, { widgetId: opened.widget.widgetId })).length, 0);
    assert.equal(await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: opened.widget.widgetId }), 1);
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("d1: stale existing stock fails closed, review refreshes it without creating a lease", async () => {
  const h = harness("d1", { licenseCount: 2, env: EXISTING_STOCK_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    seedExisting(h, "synthetic-0");
    h.rows.get("synthetic-0").nodeId = "synthetic-historical-node";
    await change(h, opened.widget, "stock-existing", { licenseIds: ["synthetic-0"], exclusiveStock: true });
    h.advance(21 * 60_000);
    await assert.rejects(() => request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "stale-existing"), error => error.code === "LICENSE_PASS_BUSY");
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 2 })).created, 0);
    assert.equal((await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "fresh-existing")).data.leaseCode, "SYNTHETIC-EXISTING-synthetic-0");
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("d1: stock-only mode also blocks generation for pending reservations from an older release", async () => {
  const h = harness("d1", { licenseCount: 2, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    const body = { widgetId: opened.widget.widgetId, token: opened.token, requestKey: "synthetic-request-older-pending", email: requestVisitorEmail("older-pending") };
    const claim = await h.feature.claim(body, { origin: SITE });
    assert.equal(claim.data.state, "reserved");
    h.env.NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY = "1";
    await assert.rejects(() => h.feature.request(body, { origin: SITE, clientKey: "older-pending" }), error => error.code === "LICENSE_PASS_GENERATION_DISABLED");
    assert.equal(h.writes.length, 0);
  } finally { h.close(); }
});

test("lease term starts when the provider creates the code", () => {
  const startAt = "2026-10-01T00:00:00.000Z";
  const endAt = new Date(Date.parse(startAt) + 365.25 * 86400000).toISOString();
  const day = describeLeaseTermStart({ startAt, endAt, claimedAt: "2026-10-02T00:00:00.000Z" });
  const hour = describeLeaseTermStart({ startAt, endAt, claimedAt: "2026-10-01T01:00:00.000Z" });
  assert.equal(day.clock, "provider-create");
  assert.equal(day.deferredStart, false);
  assert.equal(day.lostMs, 86400000);
  assert.equal(hour.lostMs, 3600000);
  assert.ok(Math.abs(day.lostFraction - (86400000 / day.termMs)) < 1e-12);
  assert.ok(day.lostFraction > 0.002 && day.lostFraction < 0.003);
});

test("d1: a prepared pass claims pre-issued codes, replays them, and backpressures when empty", async () => {
  const h = harness("d1", { licenseCount: 3, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 3 });
    assert.equal(opened.widget.readyLeaseLimit, 0);
    const configured = await change(h, opened.widget, "wallet-configure", {
      explicitOptIn: true,
      inventoryLimit: 3,
      readyLeaseLimit: 2,
      groupOverrides: [],
      name: opened.widget.name,
    });
    assert.equal(configured.widget.readyLeaseLimit, 2);
    const filled = await h.feature.replenishReadyLeases({ maxCreates: 2 });
    assert.equal(filled.created, 2);
    assert.equal(creates(h).length, 2);
    const readyEnds = new Map([...h.leases.entries()].map(([id, lease]) => [id, lease.endAt]));
    h.advance(60 * 60 * 1000);
    await h.feature.replenishReadyLeases({ maxCreates: 2 });
    const writesBeforeClaim = h.writes.length;
    const first = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "ready-one");
    assert.match(first.data.leaseCode, /^SYNTHETIC-CODE-synthetic-\d+$/);
    assert.equal(h.writes.length, writesBeforeClaim, "a ready claim makes no provider call");
    const reservations = await h.store.listReservations(ACCOUNT, { widgetId: opened.widget.widgetId });
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].state, "assigned");
    assert.equal(first.data.leaseEndsAt, readyEnds.get(reservations[0].licenseId));
    const term = describeLeaseTermStart({ startAt: h.leases.get(reservations[0].licenseId).startAt, endAt: first.data.leaseEndsAt, claimedAt: new Date(START + 60 * 60 * 1000).toISOString() });
    assert.equal(term.deferredStart, false);
    assert.equal(term.lostMs, 60 * 60 * 1000);
    const replay = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "ready-one");
    assert.equal(replay.data.leaseCode, first.data.leaseCode);
    assert.equal(replay.data.leaseEndsAt, first.data.leaseEndsAt);
    assert.equal(creates(h).length, 2);
    const second = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "ready-two");
    assert.notEqual(second.data.leaseCode, first.data.leaseCode);
    assert.equal(creates(h).length, 2);
    await assert.rejects(() => request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "ready-fallback"), { code: 'LICENSE_PASS_POOL_EMPTY' });
    assert.equal(creates(h).length, 2, "an empty prepared pool never creates on the visitor path");
    assert.notEqual(first.data.leaseCode, second.data.leaseCode);
  } finally { h.close(); }
});

test("d1: two visitors cannot take the same ready code", async () => {
  const h = harness("d1", { licenseCount: 2, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 2, readyLeaseLimit: 1, groupOverrides: [], name: opened.widget.name });
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 1 })).created, 1);
    const pooled = [...h.leases.values()][0].leaseCode;
    const results = await Promise.allSettled([
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "race-left"),
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "race-right"),
    ]);
    assert.equal(results.filter(row => row.status === 'fulfilled' && row.value.data.leaseCode === pooled).length, 1);
    assert.equal(results.filter(row => row.status === 'rejected' && row.reason.code === 'LICENSE_PASS_POOL_EMPTY').length, 1);
    assert.equal(creates(h).length, 1);
  } finally { h.close(); }
});

test("d1: one request key claims one ready code even when the requests overlap", async () => {
  const h = harness("d1", { licenseCount: 2, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 2, readyLeaseLimit: 1, groupOverrides: [], name: opened.widget.name });
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 1 })).created, 1);
    const pooled = [...h.leases.values()][0].leaseCode;
    const [same, again] = await Promise.all([
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "race-same"),
      request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "race-same"),
    ]);
    assert.equal(same.data.leaseCode, pooled);
    assert.equal(again.data.leaseCode, pooled);
    assert.equal(creates(h).length, 1);
  } finally { h.close(); }
});

test("d1: a ready code that no longer matches the provider is not dispensed", async () => {
  const h = harness("d1", { licenseCount: 3, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 3 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 3, readyLeaseLimit: 2, groupOverrides: [], name: opened.widget.name });
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 2 })).created, 2);
    const staleId = creates(h)[0].body.licenseId;
    const staleCode = h.leases.get(staleId).leaseCode;
    h.leases.set(staleId, { ...h.leases.get(staleId), leaseCode: "SYNTHETIC-CODE-STALE" });
    h.advance(16 * 60 * 1000);
    const reviewed = await h.feature.replenishReadyLeases({ maxCreates: 2 });
    assert.equal(reviewed.created, 1, "review expires the mismatched code and refills that one seat");
    assert.equal(creates(h).length, 3);
    const issued = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "after-stale");
    assert.notEqual(issued.data.leaseCode, staleCode);
    assert.equal(creates(h).length, 3);
  } finally { h.close(); }
});

test("d1: ready-pool creates stay inside the provider minute budget and stop on 429", async () => {
  const h = harness("d1", { licenseCount: 8, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 8 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 8, readyLeaseLimit: 8, groupOverrides: [], name: opened.widget.name });
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 4 })).created, 2);
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 4 })).created, 2);
    const blocked = await h.feature.replenishReadyLeases({ maxCreates: 4 });
    assert.equal(blocked.created, 0);
    assert.equal(blocked.skipped, true);
    assert.equal(creates(h).length, 4);
    h.advance(61_000);
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 4 })).created, 2);
    assert.equal(creates(h).length, 6);
  } finally { h.close(); }
});

test("d1: an unreadable provider lease stays in the ready pool", async () => {
  let failRead = false;
  let leases = new Map();
  const h = harness("d1", {
    licenseCount: 2,
    env: READY_POOL_ENV,
    readLeaseCode: async (_session, id) => {
      if (failRead) throw Object.assign(new Error("synthetic readback unavailable"), { code: "PROVIDER_TIMEOUT" });
      return leases.get(id) ?? null;
    },
  });
  leases = h.leases;
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 2, readyLeaseLimit: 2, groupOverrides: [], name: opened.widget.name });
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 2 })).created, 2);
    failRead = true;
    h.advance(16 * 60 * 1000);
    const reviewed = await h.feature.replenishReadyLeases({ maxCreates: 2 });
    assert.equal(reviewed.created, 0);
    assert.equal(await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: opened.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 2);
    assert.equal(creates(h).length, 2);
  } finally { h.close(); }
});

test("d1: a provider 429 stops the ready-pool tick", async () => {
  let createsAttempted = 0;
  const h = harness("d1", {
    licenseCount: 3,
    env: READY_POOL_ENV,
    beforeCreate: async () => {
      createsAttempted += 1;
      throw Object.assign(new Error("slow down"), { status: 429, code: "PROVIDER_HTTP_429" });
    },
  });
  try {
    const opened = await walletPass(h, { inventoryLimit: 3 });
    await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 3, readyLeaseLimit: 2, groupOverrides: [], name: opened.widget.name });
    const filled = await h.feature.replenishReadyLeases({ maxCreates: 2 });
    assert.equal(filled.limited, true);
    assert.equal(filled.created, 0);
    assert.equal(createsAttempted, 1);
    assert.equal(await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: opened.widget.widgetId }), 0);
  } finally { h.close(); }
});

test("d1: a ready lease limit of zero keeps issuance on the live path", async () => {
  const h = harness("d1", { licenseCount: 2, env: READY_POOL_ENV });
  try {
    const opened = await walletPass(h, { inventoryLimit: 2 });
    const configured = await change(h, opened.widget, "wallet-configure", { explicitOptIn: true, inventoryLimit: 2, readyLeaseLimit: 0, groupOverrides: [], name: opened.widget.name });
    assert.equal(configured.widget.readyLeaseLimit, 0);
    assert.equal((await h.feature.replenishReadyLeases({ maxCreates: 2 })).created, 0);
    const issued = await request(h, { widgetId: opened.widget.widgetId, token: opened.token }, "live-only");
    assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-synthetic-\d+$/);
    assert.equal(creates(h).length, 1);
  } finally { h.close(); }
});

for (const [flag, enabled] of [[undefined, true], ["", true], ["1", true], ["anything", true], ["0", false], ["false", false], [" OFF ", false]]) {
  test(`create hardening flag ${JSON.stringify(flag) ?? "unset"} selects the ${enabled ? "hardened" : "legacy"} path`, async () => {
    const seenRead = [];
    const h = harness("memory", { licenseCount: 1, seenRead, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CREATE_HARDENING: flag },
      beforeCreate: async () => { throw Object.assign(new Error("synthetic timeout"), { code: "PROVIDER_TIMEOUT" }); } });
    try {
      const p = await walletPass(h, { inventoryLimit: 1 });
      await assert.rejects(request(h, { widgetId: p.widget.widgetId, token: p.token }, "flag-path"));
      assert.equal(seenRead.some(options => options?.requireJsonBody === true), enabled);
      assert.equal(creates(h).length, 1);
    } finally { h.close(); }
  });
}

for (const kind of ["memory", "d1"]) test(`${kind}: uncertain create stays quarantined through null and late lease reconciliation`, async () => {
  const h = harness(kind, { licenseCount: 1, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CREATE_HARDENING: undefined },
    beforeCreate: async () => { throw Object.assign(new Error("synthetic timeout"), { code: "PROVIDER_TIMEOUT" }); } });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    await assert.rejects(request(h, { widgetId: p.widget.widgetId, token: p.token }, "uncertain-hardening"), { code: "LICENSE_PASS_GENERATION_UNCONFIRMED" });
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    assert.equal((await h.store.readAllocation(reservation.reservationId)).state, "ambiguous");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 }))[0].state, "quarantined_uncertain_create");
    const first = await h.feature.ownerReconcile(context, { reservationId: reservation.reservationId });
    assert.equal(first.data.state, "ambiguous");
    h.leases.set(reservation.licenseId, { licenseId: reservation.licenseId, leaseCode: "SYNTHETIC-LATE-CODE", startAt: new Date(START).toISOString(), endAt: "2027-10-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 50 });
    const second = await h.second.ownerReconcile(context, { reservationId: reservation.reservationId });
    assert.equal(second.data.state, "ambiguous");
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 }))[0].state, "quarantined_uncertain_create");
    assert.equal(creates(h).length, 1);
    if (h.db) {
      const row = await h.db.prepare("SELECT create_dispatched_at FROM license_pass_pool WHERE entry_id = ?").bind(reservation.entryId).first();
      assert.equal(row.create_dispatched_at, new Date(START).toISOString());
    }
  } finally { h.close(); }
});

test("d1: hardened successful create persists attribution facts without the create identity", async () => {
  const h = harness("d1", { licenseCount: 1, hardenedCreate: true, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CREATE_HARDENING: "" } });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    const result = await request(h, { widgetId: p.widget.widgetId, token: p.token }, "hardened-success");
    assert.match(result.data.leaseCode, /^SYNTHETIC-CODE-/);
    const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
    const row = await h.db.prepare("SELECT create_dispatched_at, create_lease_id_hash, create_start_at, create_end_at FROM license_pass_pool WHERE entry_id = ?").bind(reservation.entryId).first();
    assert.match(row.create_lease_id_hash, /^[a-f0-9]{64}$/);
    assert.equal(row.create_dispatched_at, new Date(START).toISOString());
    assert.equal(row.create_start_at, new Date(START).toISOString());
    assert.equal(row.create_end_at, "2027-10-01T00:00:00.000Z");
    assert.equal(JSON.stringify(row).includes(result.data.leaseCode), false);
  } finally { h.close(); }
});

for (const state of ["cooldown", "quarantined_uncertain_create"]) test(`d1: ${state} is excluded from wallet inventory and allocation`, async () => {
  const h = harness("d1", { licenseCount: 1, env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CREATE_HARDENING: "1" } });
  try {
    const p = await walletPass(h, { inventoryLimit: 1 });
    await h.db.prepare("UPDATE license_pass_pool SET state = ? WHERE tenant_id = ?").bind(state, ACCOUNT).run();
    assert.deepEqual(await h.store.listLockedLicenseIds(ACCOUNT, { licenseIds: ["synthetic-0"] }), ["synthetic-0"]);
    await assert.rejects(request(h, { widgetId: p.widget.widgetId, token: p.token }, `locked-${state}`));
    assert.equal((await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 }))[0].state, state);
    assert.equal(creates(h).length, 0);
  } finally { h.close(); }
});

async function quarantineFixture(kind, options = {}) {
  const h = harness(kind, { licenseCount: 1, ...options,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_CREATE_HARDENING: "1", NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE: "1", ...options.env },
    beforeCreate: async () => { throw Object.assign(new Error("synthetic timeout"), { code: "PROVIDER_TIMEOUT" }); },
  });
  const p = await walletPass(h, { inventoryLimit: 1 });
  await assert.rejects(request(h, { widgetId: p.widget.widgetId, token: p.token }, "reconcile-fixture"), { code: "LICENSE_PASS_GENERATION_UNCONFIRMED" });
  const [reservation] = await h.store.listReservations(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 });
  h.advance(1);
  return { h, reservation, pool: async () => (await h.store.listPool(ACCOUNT, { widgetId: p.widget.widgetId, limit: 10 }))[0] };
}

for (const kind of ["memory", "d1"]) {
  test(`${kind}: scheduled quarantine needs three nulls spanning fifteen minutes and explicit list proof`, async () => {
    const { h, reservation, pool } = await quarantineFixture(kind);
    try {
      h.advance(120000); await h.feature.scheduledQuarantineReconcile();
      h.advance(8 * 60000); await h.feature.scheduledQuarantineReconcile();
      h.advance(50 * 60000); h.rows.get(reservation.licenseId).isBound = null;
      await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
      h.rows.get(reservation.licenseId).isBound = false;
      h.advance(15000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "available");
      assert.equal((await h.store.readAllocation(reservation.reservationId)).state, "released");
    } finally { h.close(); }
  });

  test(`${kind}: three rapid nulls cannot release before fifteen minutes`, async () => {
    const { h, pool } = await quarantineFixture(kind, { env: { NODEHUB_LICENSE_PASS_QUARANTINE_OFFSETS_MINUTES: "0,1,2" } });
    try {
      await h.feature.scheduledQuarantineReconcile();
      h.advance(60000); await h.feature.scheduledQuarantineReconcile();
      h.advance(60000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
      h.advance(13 * 60000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "available");
    } finally { h.close(); }
  });

  if (kind === "d1") test(`${kind}: matching create fact adopts for admin without exposing a code`, async () => {
    const { h, reservation, pool } = await quarantineFixture(kind);
    try {
      const entry = await pool();
      await h.db.prepare("UPDATE license_pass_pool SET create_start_at=? WHERE entry_id=?").bind(new Date(START).toISOString(), entry.entryId).run();
      h.leases.set(reservation.licenseId, { leaseCode: "SYNTHETIC-ADOPT", startAt: new Date(START + 1000).toISOString(), endAt: "2027-10-01T00:00:00.000Z" });
      h.advance(120000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
      const allocation = await h.store.readAllocation(reservation.reservationId);
      assert.equal(allocation.state, "ambiguous"); assert.equal(allocation.reason, "ADOPTED_PENDING_ADMIN");
      assert.equal((await h.store.readReservationById(reservation.reservationId)).leaseCode, null);
    } finally { h.close(); }
  });

  test(`${kind}: foreign lease stays quarantined`, async () => {
    const { h, reservation, pool } = await quarantineFixture(kind);
    try {
      h.leases.set(reservation.licenseId, { leaseCode: "SYNTHETIC-FOREIGN", startAt: "2020-01-01T00:00:00.000Z" });
      h.advance(120000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
      assert.equal((await h.store.readAllocation(reservation.reservationId)).reason, "FOREIGN_LEASE");
    } finally { h.close(); }
  });

  test(`${kind}: thrown read preserves prior null evidence`, async () => {
    let fail = false;
    const { h, pool } = await quarantineFixture(kind, { quarantineRead: async () => { if (fail) throw new Error("synthetic failure"); return null; } });
    try {
      h.advance(120000); await h.feature.scheduledQuarantineReconcile();
      fail = true; h.advance(8 * 60000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
      fail = false; h.advance(2000); await h.feature.scheduledQuarantineReconcile();
      h.advance(50 * 60000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "available");
    } finally { h.close(); }
  });

  test(`${kind}: 429 defers the next scheduled read`, async () => {
    let calls = 0;
    const { h, pool } = await quarantineFixture(kind, { quarantineRead: async () => { calls++; if (calls === 1) throw Object.assign(new Error("rate limited"), { status: 429, retryAfterMs: 300000 }); return null; } });
    try {
      h.advance(120000); await h.feature.scheduledQuarantineReconcile();
      h.advance(299000); await h.second.scheduledQuarantineReconcile(); assert.equal(calls, 1);
      h.advance(1000); await h.second.scheduledQuarantineReconcile(); assert.equal(calls, 2);
      assert.equal((await pool()).state, "quarantined_uncertain_create");
    } finally { h.close(); }
  });

  test(`${kind}: disabled flag makes the job a no-op`, async () => {
    let calls = 0;
    const { h, pool } = await quarantineFixture(kind, { env: { NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE: "0" }, quarantineRead: async () => { calls++; return null; } });
    try { h.advance(86400000); assert.equal((await h.feature.scheduledQuarantineReconcile()).skipped, true); assert.equal(calls, 0); assert.equal((await pool()).state, "quarantined_uncertain_create"); }
    finally { h.close(); }
  });
}

for (const present of [false, true]) test(`d1: expired cooldown ${present ? "with lease quarantines" : "promotes on null and explicit false"}`, async () => {
  const { h, reservation, pool } = await quarantineFixture("d1");
  try {
    const entry = await pool();
    await h.db.prepare("UPDATE license_pass_pool SET state='cooldown', cooldown_until=?, quarantine_reason=NULL, quarantined_at=NULL WHERE entry_id=?").bind(new Date(START).toISOString(), entry.entryId).run();
    if (present) h.leases.set(reservation.licenseId, { leaseCode: "SYNTHETIC-COOLDOWN", startAt: new Date(START).toISOString() });
    h.advance(2000); await h.feature.scheduledQuarantineReconcile();
    assert.equal((await pool()).state, present ? "quarantined_uncertain_create" : "available");
  } finally { h.close(); }
});

test("d1: overlapping sweeps serialize and pace at most ten lease reads", async () => {
  let release;
  let entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const reads = [];
  let h;
  const fixture = await quarantineFixture("d1", { quarantineRead: async () => { reads.push(h.now()); if (reads.length === 1) { entered(); await gate; } return null; }, quarantineRow: async () => ({ isLeased: false, isBound: false }) });
  h = fixture.h;
  try {
    const entry = await fixture.pool();
    await h.db.prepare("UPDATE license_pass_pool SET state='cooldown', cooldown_until=?, quarantined_at=NULL, quarantine_reason=NULL WHERE entry_id=?").bind(new Date(START).toISOString(), entry.entryId).run();
    for (let i = 0; i < 11; i++) await h.db.prepare(`INSERT INTO license_pass_pool (tenant_id,entry_id,license_id,alias,lease_state,state,reservation_id,reserved_until,added_at,updated_at,widget_id,owner_subject_id,owner_wallet_address,cooldown_until)
      SELECT tenant_id,?, ?,alias,lease_state,'cooldown',NULL,NULL,added_at,updated_at,widget_id,owner_subject_id,owner_wallet_address,? FROM license_pass_pool WHERE entry_id=?`).bind(`lpe_synthetic_${String(i).padStart(4,"0")}`, `synthetic-extra-${i}`, new Date(START).toISOString(), entry.entryId).run();
    const first = h.feature.scheduledQuarantineReconcile();
    await started;
    assert.equal((await h.second.scheduledQuarantineReconcile()).skipped, true);
    release();
    assert.equal((await first).processed, 10);
    assert.equal(reads.length, 10);
    for (let i = 1; i < reads.length; i++) assert.ok(reads[i] - reads[i - 1] >= 2000);
  } finally { release(); h.close(); }
});

test("d1: a stored create identity hash adopts a matching lease", async () => {
  const { h, reservation, pool } = await quarantineFixture("d1");
  try {
    const entry = await pool();
    await h.db.prepare("UPDATE license_pass_pool SET create_lease_id_hash=? WHERE entry_id=?").bind(await hashLicensePassToken("SYNTHETIC-HASH-MATCH"), entry.entryId).run();
    h.leases.set(reservation.licenseId, { leaseCode: "SYNTHETIC-HASH-MATCH", startAt: "2020-01-01T00:00:00.000Z" });
    h.advance(120000); await h.feature.scheduledQuarantineReconcile();
    assert.equal((await h.store.readAllocation(reservation.reservationId)).reason, "ADOPTED_PENDING_ADMIN");
    assert.equal((await pool()).state, "quarantined_uncertain_create");
  } finally { h.close(); }
});

test("d1: re-quarantining an available entry clears old absence evidence", async () => {
  const { h, pool } = await quarantineFixture("d1");
  try {
    const entry = await pool();
    await h.db.prepare("UPDATE license_pass_pool SET state='available', reconcile_null_reads=9, reconcile_first_null_at=?, reconcile_last_read_at=?, reconcile_next_at=? WHERE entry_id=?").bind(new Date(START - 86400000).toISOString(), new Date(START).toISOString(), new Date(START).toISOString(), entry.entryId).run();
    assert.equal(await h.store.quarantineUncertainCreate({ tenantId: ACCOUNT, entryId: entry.entryId, reservationId: null, updatedAt: new Date(START + 1).toISOString() }), true);
    const history = await h.db.prepare("SELECT reconcile_null_reads, reconcile_first_null_at, reconcile_last_read_at, reconcile_next_at FROM license_pass_pool WHERE entry_id=?").bind(entry.entryId).first();
    assert.deepEqual({ ...history }, { reconcile_null_reads: 0, reconcile_first_null_at: null, reconcile_last_read_at: null, reconcile_next_at: null });
    h.advance(120000); await h.feature.scheduledQuarantineReconcile();
    assert.equal((await pool()).state, "quarantined_uncertain_create");
  } finally { h.close(); }
});

for (const listRow of [{ isLeased: false }, { isLeased: false, isBound: false, leaseState: null }, { isLeased: false, isBound: false, leaseState: "awaiting_claim" }]) {
  test(`d1: cooldown requires explicit list proof ${JSON.stringify(listRow)}`, async () => {
    const { h, pool } = await quarantineFixture("d1", { quarantineRow: async () => listRow });
    try {
      const entry = await pool();
      await h.db.prepare("UPDATE license_pass_pool SET state='cooldown', cooldown_until=?, quarantined_at=NULL, quarantine_reason=NULL WHERE entry_id=?").bind(new Date(START).toISOString(), entry.entryId).run();
      h.advance(2000); await h.feature.scheduledQuarantineReconcile();
      assert.equal((await pool()).state, "quarantined_uncertain_create");
    } finally { h.close(); }
  });
}

test("quarantine provider adapter preserves raw non-null lease and selected-row fields", async () => {
  const session = sessionFor(ACCOUNT);
  const seen = [];
  const row = { id: "synthetic-point", ownerWalletAddress: session.walletAddress, isLeased: false, isBound: false, flagged: false };
  const live = createLiveData({ request: async (path, options) => {
    seen.push({ path, options });
    if (path.endsWith("get_lease_id_by_license")) return { unexpected: true };
    if (path.endsWith("licenses_get_licenses")) return [row];
    throw new Error("unexpected synthetic route");
  } });
  assert.deepEqual(await live.readQuarantineLease(session, row.id), { unexpected: true });
  assert.deepEqual(await live.readQuarantineListRow(session, row.id), row);
  assert.equal(seen[0].options.requireJsonBody, true);
  assert.equal(seen[0].options.requireStatus200, true);
  assert.equal(seen[0].options.captureRetryAfter, true);
  assert.equal(seen[1].options.captureRetryAfter, true);
});

test("d1: a failed cooldown read discards evidence from a previous quarantine", async () => {
  const { h, pool } = await quarantineFixture("d1", { quarantineRead: async () => { throw new Error("synthetic failure"); } });
  try {
    const entry = await pool();
    await h.db.prepare("UPDATE license_pass_pool SET state='cooldown', cooldown_until=?, reconcile_null_reads=3, reconcile_first_null_at=? WHERE entry_id=?").bind(new Date(START).toISOString(), new Date(START - 86400000).toISOString(), entry.entryId).run();
    h.advance(2000); await h.feature.scheduledQuarantineReconcile();
    const history = await h.db.prepare("SELECT state, reconcile_null_reads, reconcile_first_null_at FROM license_pass_pool WHERE entry_id=?").bind(entry.entryId).first();
    assert.deepEqual({ ...history }, { state: "quarantined_uncertain_create", reconcile_null_reads: 0, reconcile_first_null_at: null });
  } finally { h.close(); }
});


test("raw revoke list booleans take precedence over stale identity flags", async () => {
  const session = sessionFor(ACCOUNT);
  let row = { id: "synthetic-fresh", ownerWalletAddress: session.walletAddress, isBound: false, isLeased: false };
  const live = createLiveData({ request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: null, isBound: true, isLeased: true, attested: true, flagged: false, inTransit: false }];
    if (path.endsWith("licenses_get_licenses")) return [row];
    throw new Error("unexpected synthetic route");
  } });
  let [target] = await live.readLicensePassTargets(session, [row.id], { requireRawRevokeFields: true });
  assert.equal(target.isBound, false);
  assert.equal(target.isLeased, false);
  row = { id: row.id, ownerWalletAddress: session.walletAddress };
  [target] = await live.readLicensePassTargets(session, [row.id], { requireRawRevokeFields: true });
  assert.equal(target.isBound, true);
  assert.equal(target.isLeased, true);
});


test("raw revoke fields fill omitted list booleans from identity", async () => {
  const session = sessionFor(ACCOUNT);
  const row = { id: "synthetic-missing-flags", ownerWalletAddress: session.walletAddress };
  const live = createLiveData({ request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [{ id: row.id, alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false }];
    if (path.endsWith("licenses_get_licenses")) return [row];
    throw new Error("unexpected synthetic route");
  } });
  const [target] = await live.readLicensePassTargets(session, [row.id], { requireRawRevokeFields: true });
  assert.equal(target.isBound, false);
  assert.equal(target.isLeased, false);
});
