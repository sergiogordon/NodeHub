/**
 * License Pass Widget: the claim lifecycle, tested at the module boundary.
 *
 * `license-pass-widget.test.mjs` covers the emitted browser script,
 * `license-pass-provider.test.mjs` covers the provider contract, and
 * `storage/d1-license-pass-store.test.mjs` covers the SQL. This file covers what
 * sits between them and is where the security properties are asserted:
 *
 *   - a published token is returned once and stored only as a hash;
 *   - a claim refuses an unknown widget, a wrong token, a missing request key,
 *     and a closed widget, in an order that leaks nothing;
 *   - concurrent visitors cannot be given the same pool entry;
 *   - the same visitor key replays to the same pass and consumes nothing;
 *   - the pass expires fifteen minutes later and the entry returns to the pool;
 *   - an anonymous answer carries no provider license id, no token, and no hash;
 *   - activation is refused while the provider write is unapproved, and even an
 *     injected gate that enables it cannot reach the network;
 *   - one tenant cannot read, activate, or consume another tenant's pool.
 *
 * The clock is injected, so every expiry assertion is exact rather than timed.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LICENSE_PASS_DEFAULT_TERMS_TEXT,
  LICENSE_PASS_RESERVATION_TTL_MS,
  createInMemoryLicensePassStore,
  createLicensePass,
  createLicensePassToken,
  hashLicensePassToken,
  timingSafeHexEqual,
} from "./license-pass.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

let createSqliteD1 = null;
try {
  ({ createSqliteD1 } = await import("./storage/d1-sqlite-shim.mjs"));
} catch (error) {
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
}

const ORIGIN = "https://manage.unetworknodes.io";
const START = Date.parse("2026-09-16T12:00:00.000Z");

/**
 * A tenant's own licenses, as the account-scoped `licenses.ids` read would
 * return them. The names are the only thing that distinguishes an eligible row
 * from a leased one, which is exactly how `deriveLicenseLeaseState` reads them.
 */
function tenantLicenses(prefix, { eligible = 3, leased = 1, bound = 1 } = {}) {
  const rows = {};
  for (let index = 0; index < eligible; index += 1) rows[`${prefix}-free-${index}`] = { id: `${prefix}-free-${index}`, alias: `Free ${index}`, isLeased: false, isBound: false };
  for (let index = 0; index < leased; index += 1) rows[`${prefix}-leased-${index}`] = { id: `${prefix}-leased-${index}`, alias: `Leased ${index}`, isLeased: true, isBound: false };
  for (let index = 0; index < bound; index += 1) rows[`${prefix}-bound-${index}`] = { id: `${prefix}-bound-${index}`, alias: `Bound ${index}`, isLeased: true, isBound: true };
  return rows;
}

function fixture({ store = createInMemoryLicensePassStore(), now = () => START, env = {}, writeGate, writeCommands, request = null, licenses = tenantLicenses("a"), tenants = { a: "acct_aaaa" } } = {}) {
  const sessions = Object.freeze({
    requireSession: async (context) => {
      const key = context?.session ?? "a";
      const tenantId = tenants[key];
      if (!tenantId) throw new Error("TEST_SESSION_UNKNOWN");
      return { tenantId, walletAddress: `0x${key.repeat(40)}`.slice(0, 42), accessToken: `token-${key}` };
    },
  });
  const calls = [];
  const feature = createLicensePass({
    store,
    sessions,
    // The reader is scoped the way the real one is: it can only ever answer for
    // licenses the session's own account holds.
    readOwnedLicenses: async (session, licenseIds) => {
      calls.push({ kind: "read", licenseIds: [...licenseIds] });
      return licenseIds.map((id) => licenses[id]).filter(Boolean);
    },
    request,
    env: { NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", ...env },
    now,
    origin: ORIGIN,
    writeGate,
    settingsCommand: writeCommands?.settingsCommand,
    command: writeCommands?.command,
  });
  return { feature, store, calls };
}

function scalableFixture({ groups, afterSettings, walletLicenses, baseStore = createInMemoryLicensePassStore() } = {}) {
  const backingStore = baseStore;
  const tenantId = "acct_aaaa";
  const walletAddress = `0x${"a".repeat(40)}`;
  const owner = { tenantId, subjectId: "owner-a", walletAddress };
  const session = { ...owner, accessToken: "token-a" };
  const license = { id: "a-free-0", alias: "Free 0", ownerWalletAddress: walletAddress, isLeased: false, isBound: false, flagged: false, inTransit: false };
  const providerLicenses = walletLicenses ?? [license];
  const lockReadCandidates = [];
  const store = {
    ...backingStore,
    async listLockedLicenseIds(id, options) {
      const candidates = [];
      const result = await backingStore.listLockedLicenseIds(id, {
        ...options,
        licenseIds: (function* captureCandidates() {
          for (const licenseId of options.licenseIds) {
            candidates.push(licenseId);
            yield licenseId;
          }
        })(),
      });
      lockReadCandidates.push(candidates);
      return result;
    },
  };
  let memberships = structuredClone(groups ?? []);
  const writes = [];
  const leases = new Map();
  let selectionReads = 0;
  let inventoryReads = 0;
  const walletSettings = {
    licenseLeaseDefaultSharePercentage: 45,
    licenseLeaseDefaultDurationMonths: 12,
    licenseLeaseDefaultMinUptimePercentage: 50,
    licenseMarketplaceOn: false,
  };
  const setGroups = next => { memberships = structuredClone(next); };
  const feature = createLicensePass({
    store,
    sessions: { requireSession: async () => session },
    readOwnedLicenses: async (_session, licenseIds) => licenseIds.includes(license.id) ? [license] : [],
    env: { NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
    now: () => START,
    origin: ORIGIN,
    resolveTenantOwner: async id => ({ ...owner, tenantId: id }),
    providerSessionForTenant: async () => session,
    readWalletPassOptions: async (_session, { assertSession } = {}) => {
      if (typeof assertSession === "function") await assertSession(session);
      return { owner, groups: structuredClone(memberships), walletSettings };
    },
    readPublishedInventory: async () => ({
      generation: 1,
      licenseIds: providerLicenses.filter(row => row?.isLeased !== true && row?.isBound !== true).map(row => row.id),
    }),
    readWalletInventory: async (_session, { assertSession } = {}) => {
      inventoryReads += 1;
      if (typeof assertSession === "function") await assertSession(session);
      return {
        owner,
        snapshot: {
          state: "ready",
          licenses: providerLicenses,
          coverage: { state: "complete", indexedCount: providerLicenses.length, providerTotal: providerLicenses.length, indexedAt: new Date(START).toISOString() },
        },
        groups: structuredClone(memberships),
        walletSettings,
      };
    },
    validateWalletSelection: async (_session, { licenseId, groupId = null, ownerWalletAddress, assertSession } = {}) => {
      selectionReads += 1;
      const currentGroups = structuredClone(memberships);
      if (typeof assertSession === "function") await assertSession(session);
      if (ownerWalletAddress.toLowerCase() !== walletAddress.toLowerCase()) throw Object.assign(new Error("LICENSE_PASS_OWNER_REQUIRED"), { code: "LICENSE_PASS_OWNER_REQUIRED", status: 403 });
      if (groupId !== null && !currentGroups.some(group => group.id === groupId && group.licenseIds.includes(licenseId))) {
        throw Object.assign(new Error("LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED"), { code: "LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED", status: 409 });
      }
      return { target: licenseId === license.id ? license : null, groups: currentGroups, walletSettings, owner };
    },
    request: async (path, options) => {
      writes.push({ path, body: options?.body });
      if (path === LICENSE_PASS_SETTINGS_COMMAND.path) await afterSettings?.({ setGroups });
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        const body = options.body;
        leases.set(body.licenseId, {
          licenseId: body.licenseId,
          leaseCode: `CODE-${body.licenseId}`,
          sharePercentage: body.sharePercentage,
          minUptimePercentage: body.minUptimePercentage,
          startAt: new Date(START).toISOString(),
          endAt: new Date(START + 30 * 86400000).toISOString(),
        });
      }
      return {};
    },
    readLeaseCode: async (_session, licenseId) => leases.get(licenseId) ?? null,
    writeGate: () => ({ enabled: true, reason: "TEST_GATE_ENABLED" }),
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
  });
  return { feature, store, writes, setGroups, lockReadCandidates, get selectionReads() { return selectionReads; }, get inventoryReads() { return inventoryReads; } };
}

/** Publish, add every eligible license, and hand back the claim credentials. */
async function published(fixtureState, { name = "Acme pass", licenseIds } = {}) {
  const publish = await fixtureState.feature.ownerUpdate({ session: "a" }, { action: "publish", name, terms: "One pass per visitor." });
  const widgetId = publish.data.widget.widgetId;
  const token = publish.data.token;
  if (licenseIds) await fixtureState.feature.ownerUpdate({ session: "a" }, { action: "add-pool", licenseIds });
  return { widgetId, token, publish };
}

async function assertInitialMembershipDriftIsSafe(store) {
  const group = { id: "group-one", name: "Group One", licenseIds: ["a-free-0"] };
  const state = scalableFixture({ groups: [group], baseStore: store });
  const context = { session: "a" };
  const created = (await state.feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name: "Group membership drift pass",
    explicitOptIn: true,
    inventoryLimit: 1,
    groupOverrides: [{ groupId: "group-one", leaseTerms: { sharePercentage: 60 } }],
    policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
  })).data;
  const update = async (widgetId, action) => {
    const widget = (await state.feature.ownerList(context, widgetId)).data.widget;
    return (await state.feature.ownerPassUpdate(context, { widgetId, expectedRevision: widget.revision, action })).data;
  };
  const publishedPass = await update(created.widget.widgetId, "publish");
  await update(created.widget.widgetId, "open");
  const claim = await state.feature.claim({
    widgetId: created.widget.widgetId,
    token: publishedPass.token,
    requestKey: "request-key-initial-group-drift-aaa",
    email: "visitor-initial-drift@example.test",
  }, { origin: ORIGIN });

  // Simulate membership changing after a visitor reserves the pass but before
  // activation's first provider-side target validation.
  state.setGroups([{ ...group, licenseIds: [] }]);
  await assert.rejects(
    () => state.feature.ownerActivate(context, { reservationId: claim.data.passId }),
    error => code(error) === "LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED" && error.status === 409,
  );

  const reservation = await state.store.readReservationById(claim.data.passId);
  const allocation = await state.store.readAllocation(claim.data.passId);
  const activity = await state.feature.ownerActivity(context, { limit: 10 });
  assert.equal(reservation.state, "released");
  assert.equal(reservation.leaseCode, null);
  assert.equal(allocation.state, "failed_safe");
  assert.equal(allocation.reason, "PREWRITE_REVALIDATION_FAILED");
  assert.equal(activity.data.jobs[0].state, "refused");
  assert.equal(activity.data.jobs[0].reason, "PREWRITE_REVALIDATION_FAILED");
  assert.deepEqual((await state.feature.ownerConfig(context)).data.pool, { available: 1, reserved: 0, assigned: 0, disabled: 0, total: 1 });
  assert.deepEqual(state.writes, [], "no settings or lease-create provider command is sent before initial validation succeeds");
}

const code = (error) => error?.code ?? String(error);

describe("license pass module", () => {
  it("returns a published token exactly once and stores only its hash", async () => {
    const state = fixture();
    const publish = await published(state);
    assert.equal(publish.token.length, 32);
    assert.equal(publish.publish.data.widget.state, "open");
    assert.equal(publish.publish.data.widget.hasToken, true);
    assert.equal(publish.publish.data.widget.tokenIssuedAt, "2026-09-16T12:00:00.000Z");

    const read = await state.feature.ownerConfig({ session: "a" });
    assert.equal(read.data.widget.widgetId, publish.widgetId);
    assert.equal(read.data.widget.hasToken, true);
    assert.equal(Object.hasOwn(read.data.widget, "token"), false);
    // The one place the raw token could hide is the stored record. It must not.
    const stored = await state.store.readConfig("acct_aaaa");
    assert.equal(stored.tokenHash, await hashLicensePassToken(publish.token));
    assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(stored).includes(publish.token), false);

    // `publish` again rotates: the old token stops working and a new one is
    // returned, so a leaked snippet can be revoked without unpublishing.
    const rotated = await state.feature.ownerUpdate({ session: "a" }, { action: "publish" });
    assert.notEqual(rotated.data.token, publish.token);
    assert.equal(rotated.data.widget.name, "Acme pass");
    await assert.rejects(
      () => state.feature.claim({ widgetId: publish.widgetId, token: publish.token, requestKey: "request-key-aaaaaaaaaaaa" }),
      (error) => code(error) === "LICENSE_PASS_TOKEN_INVALID" && error.status === 401,
    );
  });

  it("refuses an unknown widget, a wrong token, a missing key, and a closed widget", async () => {
    const state = fixture();
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const requestKey = "request-key-aaaaaaaaaaaa";

    await assert.rejects(
      () => state.feature.claim({ widgetId: "lpw_0000000000000000000000000000dead", token, requestKey }),
      (error) => code(error) === "LICENSE_PASS_WIDGET_NOT_FOUND" && error.status === 404,
    );
    await assert.rejects(
      () => state.feature.claim({ widgetId, token: "not-the-widget-token-000000", requestKey }),
      (error) => code(error) === "LICENSE_PASS_TOKEN_INVALID" && error.status === 401,
    );
    await assert.rejects(
      () => state.feature.claim({ widgetId, token }),
      (error) => code(error) === "LICENSE_PASS_REQUEST_KEY_REQUIRED" && error.status === 400,
    );

    await state.feature.ownerUpdate({ session: "a" }, { action: "close" });
    // A closed widget is refused for a correct token, and a wrong token is still
    // the 401 it was: the state of the widget is not an oracle for a caller who
    // cannot present the token.
    await assert.rejects(
      () => state.feature.claim({ widgetId, token, requestKey }),
      (error) => code(error) === "LICENSE_PASS_WIDGET_CLOSED" && error.status === 403,
    );
    await assert.rejects(
      () => state.feature.claim({ widgetId, token: "not-the-widget-token-000000", requestKey }),
      (error) => code(error) === "LICENSE_PASS_TOKEN_INVALID" && error.status === 401,
    );
    // Reopening does not need a new token, so the tenant's snippet keeps working.
    await state.feature.ownerUpdate({ session: "a" }, { action: "open" });
    const reopened = await state.feature.claim({ widgetId, token, requestKey });
    assert.equal(reopened.data.state, "reserved");
  });

  it("gives concurrent visitors distinct entries and refuses the ones past the pool", async () => {
    const state = fixture({ licenses: tenantLicenses("a", { eligible: 5, leased: 0, bound: 0 }) });
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0", "a-free-1", "a-free-2", "a-free-3", "a-free-4"] });
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 5, reserved: 0, assigned: 0, disabled: 0, total: 5 });

    const attempts = await Promise.allSettled(
      Array.from({ length: 25 }, (unused, index) => state.feature.claim({ widgetId, token, requestKey: `request-key-concurrent-${String(index).padStart(4, "0")}` })),
    );
    const granted = attempts.filter((attempt) => attempt.status === "fulfilled").map((attempt) => attempt.value.data);
    const refused = attempts.filter((attempt) => attempt.status === "rejected");

    assert.equal(granted.length, 5);
    assert.equal(refused.length, 20);
    for (const error of refused) assert.equal(code(error.reason), "LICENSE_PASS_POOL_EMPTY");
    // Five passes, five distinct licenses: no entry was handed out twice.
    assert.equal(new Set(granted.map((pass) => pass.passId)).size, 5);
    assert.equal(new Set(granted.map((pass) => pass.licenseLabel)).size, 5);
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 0, reserved: 5, assigned: 0, disabled: 0, total: 5 });
  });

  it("replays the same pass for the same visitor key and consumes one entry", async () => {
    const state = fixture();
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0", "a-free-1"] });
    const requestKey = "request-key-replay-aaaaaaaa";

    const first = await state.feature.claim({ widgetId, token, requestKey });
    const second = await state.feature.claim({ widgetId, token, requestKey });
    assert.equal(second.data.passId, first.data.passId);
    assert.equal(second.data.replayed, true);
    assert.equal(first.data.replayed, false);
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 1, reserved: 1, assigned: 0, disabled: 0, total: 2 });
    assert.equal((await state.feature.ownerActivity({ session: "a" }, { limit: 10 })).data.reservations.length, 1);

    // The same key rotated by one character is a different visitor and takes the
    // second entry, so replay is keyed on the key rather than on the widget.
    const other = await state.feature.claim({ widgetId, token, requestKey: "request-key-replay-aaaaaaab" });
    assert.notEqual(other.data.passId, first.data.passId);
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 0, reserved: 2, assigned: 0, disabled: 0, total: 2 });
  });

  it("expires a pass after fifteen minutes and returns its entry to the pool", async () => {
    let clock = START;
    const state = fixture({ now: () => clock });
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const requestKey = "request-key-expiry-aaaaaaaa";
    const claim = await state.feature.claim({ widgetId, token, requestKey });
    assert.equal(claim.data.expiresAt, new Date(START + LICENSE_PASS_RESERVATION_TTL_MS).toISOString());

    // One millisecond before the deadline the pass is still live.
    clock = START + LICENSE_PASS_RESERVATION_TTL_MS - 1;
    assert.equal((await state.feature.readPass(claim.data.passId, requestKey)).data.state, "reserved");

    clock = START + LICENSE_PASS_RESERVATION_TTL_MS + 1;
    assert.equal((await state.feature.readPass(claim.data.passId, requestKey)).data.state, "expired");
    assert.equal((await state.store.readReservationById(claim.data.passId)).state, "reserved");

    // The next claim sweeps, so the license is dispensible again and the stale
    // reservation is durable history rather than a permanent hold.
    const next = await state.feature.claim({ widgetId, token, requestKey: "request-key-expiry-bbbbbbbb" });
    assert.equal(next.data.licenseLabel, "Free 0");
    assert.equal((await state.store.readReservationById(claim.data.passId)).state, "expired");
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 0, reserved: 1, assigned: 0, disabled: 0, total: 1 });
  });

  it("refuses owner activation while the provider write is unapproved, without calling the transport", async () => {
    const transport = [];
    const state = fixture({ request: async (path) => { transport.push(path); return {}; } });
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const claim = await state.feature.claim({ widgetId, token, requestKey: "request-key-activate-aaaaaa" });

    await assert.rejects(
      () => state.feature.ownerActivate({ session: "a" }, { reservationId: claim.data.passId }),
      (error) => code(error) === "LICENSE_PASS_GENERATION_DISABLED" && error.status === 503,
    );
    assert.deepEqual(transport, []);
    // The refusal is recorded, the pass stays live, and the store still holds no
    // lease code: nothing invented a credential a provider never issued.
    const activity = await state.feature.ownerActivity({ session: "a" }, { limit: 10 });
    assert.equal(activity.data.jobs.length, 1);
    assert.deepEqual(activity.data.jobs[0].state, "refused");
    assert.equal(activity.data.jobs[0].reason, "WRITE_NOT_APPROVED");
    assert.equal(activity.data.reservations[0].state, "reserved");
    assert.equal(activity.data.reservations[0].leaseCode, null);
    assert.equal((await state.store.readReservationById(claim.data.passId)).leaseCode, null);
  });

  it("refuses legacy config issuance even when the pilot and provider gate are enabled", async () => {
    const enabled = () => ({ enabled: true, reason: "TEST_GATE_ENABLED" });
    const transport = [];
    const state = fixture({
      env: { NODEHUB_LICENSE_PASS_PILOT_TENANT: "acct_aaaa" },
      writeGate: enabled,
      writeCommands: {
        settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
        command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
      },
      request: async path => { transport.push(path); return {}; },
    });
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const claim = await state.feature.claim({ widgetId, token, requestKey: "request-key-activated-aaaa" });
    await assert.rejects(
      () => state.feature.ownerActivate({ session: "a" }, { reservationId: claim.data.passId }),
      error => code(error) === "LICENSE_PASS_POLICY_REQUIRED" && error.status === 403,
    );
    assert.deepEqual(transport, []);
    assert.equal((await state.store.readReservationById(claim.data.passId)).state, "reserved");
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 0, reserved: 1, assigned: 0, disabled: 0, total: 1 });
  });

  it("keeps anonymous answers free of license ids, tokens, and hashes", async () => {
    const state = fixture();
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const requestKey = "request-key-secrets-aaaaaaaa";
    const descriptor = JSON.stringify((await state.feature.publicWidget(widgetId)).data);
    const claim = await state.feature.claim({ widgetId, token, requestKey });
    const pass = await state.feature.readPass(claim.data.passId, requestKey);
    const anonymous = JSON.stringify([descriptor, claim.data, pass.data]);

    // The provider license id, the widget token, and the hashed visitor key are
    // each absent from every anonymous answer.
    assert.equal(anonymous.includes("a-free-0"), false);
    assert.equal(anonymous.includes(token), false);
    assert.equal(anonymous.includes(await hashLicensePassToken(requestKey)), false);
    assert.equal(anonymous.includes(await hashLicensePassToken(token)), false);
    assert.equal(anonymous.includes("tokenHash"), false);
    // What the visitor does get: their pass, its state, its deadline, the
    // tenant's own label for the license, and an honest generation status.
    assert.equal(claim.data.licenseLabel, "Free 0");
    assert.equal(claim.data.license, undefined);
    assert.equal(claim.data.providerGeneration, "queued");
    assert.equal(claim.data.providerGenerationReason, "WRITE_NOT_APPROVED");
    assert.equal(claim.data.leaseCode, null);
    // The owner's own activity read is the authenticated half and does carry the
    // license identity, because the tenant already holds that inventory.
    const activity = await state.feature.ownerActivity({ session: "a" }, { limit: 10 });
    assert.equal(activity.data.reservations[0].license.id, "a-free-0");
  });

  it("refuses an ineligible or unowned license and never puts it in the pool", async () => {
    const state = fixture();
    const { widgetId } = await published(state);
    const added = await state.feature.ownerUpdate({ session: "a" }, { action: "add-pool", licenseIds: ["a-free-0", "a-leased-0", "a-bound-0", "not-owned-0"] });
    assert.deepEqual(added.data.poolResult, [{ licenseId: "a-free-0", entryId: added.data.poolResult[0].entryId, outcome: "inserted" }]);
    assert.deepEqual(added.data.rejected, [
      { licenseId: "a-leased-0", reason: "already_leased" },
      { licenseId: "a-bound-0", reason: "device_bound" },
      { licenseId: "not-owned-0", reason: "not_owned" },
    ]);
    assert.deepEqual(added.data.pool, { available: 1, reserved: 0, assigned: 0, disabled: 0, total: 1 });

    // Removing takes the entry out of rotation, and re-adding revives that same
    // row rather than creating a second claimable copy of one license.
    const entryId = added.data.poolResult[0].entryId;
    const removed = await state.feature.ownerUpdate({ session: "a" }, { action: "remove-pool", entryIds: [entryId] });
    assert.deepEqual(removed.data.poolResult, { removed: [entryId], refused: [] });
    assert.deepEqual(removed.data.pool, { available: 0, reserved: 0, assigned: 0, disabled: 1, total: 1 });
    const revived = await state.feature.ownerUpdate({ session: "a" }, { action: "add-pool", licenseIds: ["a-free-0"] });
    assert.deepEqual(revived.data.poolResult, [{ licenseId: "a-free-0", entryId, outcome: "revived" }]);
    await assert.rejects(
      () => state.feature.publicWidget("lpw_0000000000000000000000000000dead"),
      (error) => code(error) === "LICENSE_PASS_WIDGET_NOT_FOUND" && error.status === 404,
    );
    const descriptor = await state.feature.publicWidget(widgetId);
    assert.equal(Object.hasOwn(descriptor.data, "pool"), false);
    assert.equal(descriptor.data.availableCount, 1);
  });

  it("isolates two tenants that share one store", async () => {
    const store = createInMemoryLicensePassStore();
    const tenants = { a: "acct_aaaa", b: "acct_bbbb" };
    const encoder = { a: tenantLicenses("a"), b: tenantLicenses("b") };
    const sessions = Object.freeze({ requireSession: async (context) => ({ tenantId: tenants[context.session], walletAddress: `0x${context.session.repeat(40)}`, accessToken: `token-${context.session}` }) });
    const build = (key) => createLicensePass({
      store,
      sessions,
      readOwnedLicenses: async (session, ids) => {
        assert.equal(session.tenantId, tenants[key]);
        return ids.map((id) => encoder[key][id]).filter(Boolean);
      },
      request: null,
      env: {},
      now: () => START,
      origin: ORIGIN,
    });
    const a = build("a");
    const b = build("b");

    const publishedA = await a.ownerUpdate({ session: "a" }, { action: "publish", name: "Tenant A" });
    const publishedB = await b.ownerUpdate({ session: "b" }, { action: "publish", name: "Tenant B" });
    assert.notEqual(publishedA.data.widget.widgetId, publishedB.data.widget.widgetId);
    await a.ownerUpdate({ session: "a" }, { action: "add-pool", licenseIds: ["a-free-0"] });
    await b.ownerUpdate({ session: "b" }, { action: "add-pool", licenseIds: ["b-free-0"] });

    // Neither owner read sees the other tenant's config, pool, or activity.
    const configA = await a.ownerConfig({ session: "a" });
    const configB = await b.ownerConfig({ session: "b" });
    assert.equal(configA.data.widget.name, "Tenant A");
    assert.equal(configB.data.widget.name, "Tenant B");
    assert.deepEqual(configA.data.pool, { available: 1, reserved: 0, assigned: 0, disabled: 0, total: 1 });

    const claimA = await a.claim({ widgetId: publishedA.data.widget.widgetId, token: publishedA.data.token, requestKey: "request-key-tenant-a-aaaaa" });
    assert.equal(claimA.data.licenseLabel, "Free 0");
    assert.equal((await b.ownerActivity({ session: "b" }, { limit: 10 })).data.reservations.length, 0);
    assert.equal((await a.ownerActivity({ session: "a" }, { limit: 10 })).data.reservations.length, 1);

    // Tenant B cannot activate tenant A's pass, and B's widget cannot claim A's
    // entry even with its own valid token.
    await assert.rejects(
      () => b.ownerActivate({ session: "b" }, { reservationId: claimA.data.passId }),
      (error) => code(error) === "LICENSE_PASS_PASS_NOT_FOUND" && error.status === 404,
    );
    const claimB = await b.claim({ widgetId: publishedB.data.widget.widgetId, token: publishedB.data.token, requestKey: "request-key-tenant-b-aaaaa" });
    assert.equal(claimB.data.licenseLabel, "Free 0");
    assert.notEqual(claimB.data.passId, claimA.data.passId);
    assert.equal((await b.ownerActivity({ session: "b" }, { limit: 10 })).data.jobs.length, 1);
  });

  it("revalidates a changed wallet group before CREATE and releases without quarantining", async () => {
    const originalGroups = [
      { id: "group-one", name: "Group One", licenseIds: ["a-free-0"] },
      { id: "group-two", name: "Group Two", licenseIds: [] },
    ];
    const state = scalableFixture({
      groups: originalGroups,
      afterSettings: async ({ setGroups }) => setGroups([
        originalGroups[0],
        { ...originalGroups[1], licenseIds: ["a-free-0"] },
      ]),
    });
    const context = { session: "a" };
    const created = (await state.feature.ownerPassUpdate(context, {
      action: "wallet-create",
      name: "Group override pass",
      explicitOptIn: true,
      inventoryLimit: 1,
      groupOverrides: [
        { groupId: "group-one", leaseTerms: { sharePercentage: 60 } },
        { groupId: "group-two", leaseTerms: { sharePercentage: 70 } },
      ],
      policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
    })).data;
    const update = async (widgetId, action) => {
      const widget = (await state.feature.ownerList(context, widgetId)).data.widget;
      return (await state.feature.ownerPassUpdate(context, { widgetId, expectedRevision: widget.revision, action })).data;
    };
    const published = await update(created.widget.widgetId, "publish");
    await update(created.widget.widgetId, "open");

    await assert.rejects(
      () => state.feature.request({
        widgetId: created.widget.widgetId,
        token: published.token,
        requestKey: "request-key-group-recheck-aaaa",
        email: "visitor-group-recheck@example.test",
      }, { origin: ORIGIN }),
      error => code(error) === "LICENSE_PASS_GENERATION_FAILED" && error.status === 502,
    );
    const [reservation] = await state.store.listReservations("acct_aaaa", { widgetId: created.widget.widgetId, limit: 10 });
    assert.equal(reservation.selectedGroupId, "group-one");
    assert.equal(reservation.termsSnapshot.sharePercentage, 60);
    assert.equal(reservation.state, "released");
    const allocation = await state.store.readAllocation(reservation.reservationId);
    assert.equal(allocation.state, "failed_safe");
    assert.equal(allocation.reason, "CREATE_NOT_DISPATCHED");
    assert.equal(state.selectionReads, 3, "activation rereads membership for target, settings, and the final CREATE guard");
    assert.equal(state.writes.filter(write => write.path === LICENSE_PASS_SETTINGS_COMMAND.path).length, 1);
    assert.equal(state.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 0,
      "the second applicable override invalidates the final pre-write snapshot, so provider CREATE is never sent");
    assert.deepEqual((await state.feature.ownerConfig({ session: "a" })).data.pool, { available: 1, reserved: 0, assigned: 0, disabled: 0, total: 1 });
  });

  it("reads provider eligibility once when the pass has no group override", async () => {
    const state = scalableFixture();
    const context = { session: "a" };
    const created = (await state.feature.ownerPassUpdate(context, {
      action: "wallet-create",
      name: "Direct pass",
      explicitOptIn: true,
      inventoryLimit: 1,
      policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
    })).data;
    const update = async (widgetId, action) => {
      const widget = (await state.feature.ownerList(context, widgetId)).data.widget;
      return (await state.feature.ownerPassUpdate(context, { widgetId, expectedRevision: widget.revision, action })).data;
    };
    const published = await update(created.widget.widgetId, "publish");
    await update(created.widget.widgetId, "open");
    const issued = await state.feature.request({
      widgetId: created.widget.widgetId,
      token: published.token,
      requestKey: "request-key-one-eligibility-aaa",
      email: "visitor-one-check@example.test",
    }, { origin: ORIGIN });
    assert.match(issued.data.leaseCode, /^CODE-a-free-0$/);
    assert.equal(state.selectionReads, 1, "settings and CREATE do not repeat the eligibility read");
    assert.equal(state.writes.filter(write => write.path === LICENSE_PASS_SETTINGS_COMMAND.path).length, 1);
    assert.equal(state.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 1);
  });

  it("starts the eligibility read before the activation fence returns", async () => {
    const state = scalableFixture();
    const renew = state.store.renewReservation.bind(state.store);
    let readsWhenRenewStarted = null;
    state.store.renewReservation = async (...args) => {
      readsWhenRenewStarted = state.selectionReads;
      return renew(...args);
    };
    const context = { session: "a" };
    const created = (await state.feature.ownerPassUpdate(context, {
      action: "wallet-create",
      name: "Overlapped pass",
      explicitOptIn: true,
      inventoryLimit: 1,
      policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
    })).data;
    const update = async (widgetId, action) => {
      const widget = (await state.feature.ownerList(context, widgetId)).data.widget;
      return (await state.feature.ownerPassUpdate(context, { widgetId, expectedRevision: widget.revision, action })).data;
    };
    const published = await update(created.widget.widgetId, "publish");
    await update(created.widget.widgetId, "open");
    const issued = await state.feature.request({
      widgetId: created.widget.widgetId,
      token: published.token,
      requestKey: "request-key-overlap-fence-aaaa",
      email: "visitor-overlap-fence@example.test",
    }, { origin: ORIGIN });
    assert.match(issued.data.leaseCode, /^CODE-a-free-0$/);
    assert.equal(readsWhenRenewStarted, 1, "the eligibility read is already in flight when the fence renew starts");
    assert.equal(state.selectionReads, 1);
  });

  it("releases a scalable reservation when the initial membership revalidation rejects before any provider write", async () => {
    await assertInitialMembershipDriftIsSafe(createInMemoryLicensePassStore());
  });

  it("releases a scalable reservation after initial membership drift in the D1 SQLite shim", { skip: createSqliteD1 ? false : "node:sqlite unavailable" }, async () => {
    const db = createSqliteD1();
    try {
      db.exec(readMigrationSql());
      await assertInitialMembershipDriftIsSafe(createD1LicensePassStore({ db, storageKey: "5b".repeat(32) }));
    } finally {
      db.close();
    }
  });

  it("wallet-create rejects an unowned group without reading inventory", async () => {
    const state = scalableFixture({ groups: [{ id: "group-one", name: "Group One", licenseIds: ["a-free-0"] }] });
    await assert.rejects(() => state.feature.ownerPassUpdate({ session: "a" }, {
      action: "wallet-create",
      name: "Foreign group",
      explicitOptIn: true,
      inventoryLimit: 1000,
      groupOverrides: [{ groupId: "foreign-group", leaseTerms: { sharePercentage: 60 } }],
      policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
    }), error => code(error) === "LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED" && error.status === 403);
    assert.equal(state.inventoryReads, 0);
  });

  it("looks up durable locks only for eligible wallet candidates, before applying the refill ceiling", async () => {
    const walletAddress = `0x${"a".repeat(40)}`;
    const state = scalableFixture({ walletLicenses: [
      { id: "a-free-0", alias: "Free 0", ownerWalletAddress: walletAddress, isLeased: false, isBound: false, flagged: false, inTransit: false },
      { id: "z-leased", alias: "Leased", ownerWalletAddress: walletAddress, isLeased: true, isBound: false, flagged: false, inTransit: false },
      { id: "z-bound", alias: "Bound", ownerWalletAddress: walletAddress, isLeased: false, isBound: true, flagged: false, inTransit: false },
    ] });
    const created = (await state.feature.ownerPassUpdate({ session: "a" }, {
      action: "wallet-create",
      name: "Candidate lock scope",
      explicitOptIn: true,
      inventoryLimit: 1,
      groupOverrides: [],
      policy: { hardLimit: 0, allowedOrigins: [ORIGIN], passExpiresAt: null },
    })).data;
    assert.equal(state.inventoryReads, 0, "creating a paused dispenser does not read wallet inventory");
    assert.deepEqual(state.lockReadCandidates, []);
    const published = (await state.feature.ownerPassUpdate({ session: "a" }, {
      widgetId: created.widget.widgetId,
      action: "publish",
      expectedRevision: created.widget.revision,
    })).data;
    await state.feature.ownerPassUpdate({ session: "a" }, {
      widgetId: created.widget.widgetId,
      action: "open",
      expectedRevision: published.widget.revision,
    });
    assert.deepEqual(state.lockReadCandidates, [["a-free-0"]]);
  });

  it("leaves no path to a pass without the visitor's own key, and the token primitives hold", async () => {
    const state = fixture();
    const { widgetId, token } = await published(state, { licenseIds: ["a-free-0"] });
    const requestKey = "request-key-keygate-aaaaaaa";
    const claim = await state.feature.claim({ widgetId, token, requestKey });

    await assert.rejects(
      () => state.feature.readPass(claim.data.passId, "request-key-keygate-aaaaaab"),
      (error) => code(error) === "LICENSE_PASS_PASS_TOKEN_INVALID" && error.status === 401,
    );
    await assert.rejects(
      () => state.feature.readPass("lpr_0000000000000000000000000000dead", requestKey),
      (error) => code(error) === "LICENSE_PASS_PASS_NOT_FOUND" && error.status === 404,
    );

    const generated = createLicensePassToken();
    assert.match(generated, /^[A-Za-z0-9_-]{16,128}$/);
    assert.notEqual(createLicensePassToken(), generated);
    assert.equal((await hashLicensePassToken(generated)).length, 64);
    assert.equal(await hashLicensePassToken(generated), await hashLicensePassToken(generated));
    assert.equal(timingSafeHexEqual("a".repeat(64), "a".repeat(64)), true);
    assert.equal(timingSafeHexEqual("a".repeat(64), "a".repeat(63) + "b"), false);
    assert.equal(timingSafeHexEqual("a".repeat(64), "a".repeat(63)), false);
    assert.equal(timingSafeHexEqual("", ""), false);
    assert.equal(LICENSE_PASS_DEFAULT_TERMS_TEXT.length > 0, true);
  });
});
