import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LICENSE_LEASE_STATE,
  LICENSE_LEASE_STATE_FILTERS,
  LICENSE_PASS_CREATE_LEASE_COMMAND,
  LICENSE_PASS_DEFAULT_TERMS,
  LICENSE_PASS_ELIGIBILITY,
  LICENSE_PASS_SETTINGS_COMMAND,
  LICENSE_PASS_TERM_BOUNDS,
  LICENSE_PASS_WRITE_APPROVED,
  WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED,
  assertRequestableLicenseLeaseState,
  buildLicensePassCreateLeaseBody,
  buildLicensePassSettingsBody,
  deriveLicenseLeaseState,
  endedLeasePoolRelease,
  evaluateLicensePassEligibility,
  licensePassWriteGate,
  resolveLicensePassTerms,
  walletInventoryLicensePassWriteCommands,
  walletInventoryLicensePassWriteGate,
  writeLicensePassLease,
} from "./license-pass-provider.mjs";
import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { assertLicenseList } from "./schemas.mjs";
import { SOURCE_ONLY_UPSTREAM_ROUTES } from "./source-routes.mjs";

const NOW = () => Date.parse("2026-09-16T00:00:00.000Z");

function ownedRow(overrides = {}) {
  return { id: "license_1", ownerWalletAddress: "0xOwner", isLeased: false, isBound: false, ...overrides };
}

test("lease state vocabulary is exactly the observed portal filter set", () => {
  assert.deepEqual([...LICENSE_LEASE_STATE_FILTERS], ["not_leased", "awaiting_claim", "leased", "leased_no_device", "leased_device"]);
  for (const state of LICENSE_LEASE_STATE_FILTERS) assert.equal(assertRequestableLicenseLeaseState(state), state);
  for (const rejected of [LICENSE_LEASE_STATE.UNKNOWN, "", "activated", "Not Leased", null, 7, undefined]) {
    assert.throws(() => assertRequestableLicenseLeaseState(rejected), /LICENSE_LEASE_STATE_INVALID/);
  }
});

test("lease state derivation mirrors the portal's bound-wins projection", () => {
  assert.equal(deriveLicenseLeaseState({ isLeased: false }), LICENSE_LEASE_STATE.NOT_LEASED);
  assert.equal(deriveLicenseLeaseState({ isLeased: true }), LICENSE_LEASE_STATE.LEASED);
  assert.equal(deriveLicenseLeaseState({ isLeased: true, isBound: false }), LICENSE_LEASE_STATE.LEASED_NO_DEVICE);
  assert.equal(deriveLicenseLeaseState({ isLeased: true, isBound: true }), LICENSE_LEASE_STATE.LEASED_DEVICE);
  // A bound device wins even when the lease flag was not reported.
  assert.equal(deriveLicenseLeaseState({ isBound: true }), LICENSE_LEASE_STATE.LEASED_DEVICE);
  // An unreported pair is never guessed into a dispensible state.
  assert.equal(deriveLicenseLeaseState({}), LICENSE_LEASE_STATE.UNKNOWN);
  assert.equal(deriveLicenseLeaseState(null), LICENSE_LEASE_STATE.UNKNOWN);
  assert.equal(deriveLicenseLeaseState({ leaseState: "leased_device" }), LICENSE_LEASE_STATE.LEASED_DEVICE);
  assert.equal(deriveLicenseLeaseState({ leaseState: "unreported" }), LICENSE_LEASE_STATE.UNKNOWN);
  // `awaiting_claim` is only ever provider-reported, never derived locally.
  assert.equal(deriveLicenseLeaseState({ isLeased: true, isBound: false, leaseId: "lease_1" }), LICENSE_LEASE_STATE.LEASED_NO_DEVICE);
});

test("only a free, unbound owned license is eligible for a pass", () => {
  const eligible = evaluateLicensePassEligibility({ licenseId: "license_1", row: ownedRow(), ownerWalletAddress: "0xOwner" });
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.reason, LICENSE_PASS_ELIGIBILITY.ELIGIBLE);
  assert.equal(eligible.leaseState, LICENSE_LEASE_STATE.NOT_LEASED);

  const cases = [
    ["license_2", ownedRow(), LICENSE_PASS_ELIGIBILITY.TARGET_MISMATCH],
    ["license_1", null, LICENSE_PASS_ELIGIBILITY.TARGET_MISMATCH],
    ["license_1", ownedRow({ isLeased: true }), LICENSE_PASS_ELIGIBILITY.ALREADY_LEASED],
    ["license_1", ownedRow({ isLeased: true, isBound: false }), LICENSE_PASS_ELIGIBILITY.ALREADY_LEASED],
    ["license_1", ownedRow({ isLeased: true, isBound: true, deviceName: "node-7" }), LICENSE_PASS_ELIGIBILITY.DEVICE_BOUND],
    ["license_1", ownedRow({ leaseState: "awaiting_claim", isLeased: true }), LICENSE_PASS_ELIGIBILITY.AWAITING_CLAIM],
    ["license_1", ownedRow({ isLeased: undefined, isBound: undefined }), LICENSE_PASS_ELIGIBILITY.STATE_UNKNOWN],
  ];
  for (const [licenseId, row, reason] of cases) {
    const result = evaluateLicensePassEligibility({ licenseId, row, ownerWalletAddress: "0xOwner" });
    assert.equal(result.eligible, false, reason);
    assert.equal(result.reason, reason);
  }
});

test("a wallet mismatch is rejected even when the license is free", () => {
  const result = evaluateLicensePassEligibility({ licenseId: "license_1", row: ownedRow(), ownerWalletAddress: "0xSomeoneElse" });
  assert.equal(result.eligible, false);
  assert.equal(result.reason, LICENSE_PASS_ELIGIBILITY.NOT_OWNED);
  // An unreported owner column cannot fail the check; the owned read is upstream.
  assert.equal(evaluateLicensePassEligibility({ licenseId: "license_1", row: ownedRow({ ownerWalletAddress: undefined }), ownerWalletAddress: "0xOwner" }).eligible, true);
});

test("eligibility detail carries the facts the widget shows", () => {
  const result = evaluateLicensePassEligibility({ licenseId: "license_1", row: ownedRow({ isLeased: true, isBound: true, leaseId: "lease_9", deviceName: "node-7" }) });
  assert.deepEqual({ ...result }, {
    eligible: false,
    reason: LICENSE_PASS_ELIGIBILITY.DEVICE_BOUND,
    licenseId: "license_1",
    leaseState: LICENSE_LEASE_STATE.LEASED_DEVICE,
    isLeased: true,
    isBound: true,
    leaseId: "lease_9",
    deviceName: "node-7",
  });
});

test("terms fall back license settings, then wallet settings, then portal literals", () => {
  const fromLicense = resolveLicensePassTerms({
    licenseSettings: { leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: false },
    walletSettings: { licenseLeaseDefaultSharePercentage: 10, licenseLeaseDefaultDurationMonths: 1, licenseLeaseDefaultMinUptimePercentage: 5, licenseMarketplaceOn: true },
  });
  assert.deepEqual({ ...fromLicense }, { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 60, marketplaceOn: false, source: "license_settings" });

  const fromWallet = resolveLicensePassTerms({ walletSettings: { licenseLeaseDefaultSharePercentage: 55, licenseLeaseDefaultDurationMonths: 3, licenseLeaseDefaultMinUptimePercentage: 20, licenseMarketplaceOn: true } });
  assert.deepEqual({ ...fromWallet }, { sharePercentage: 55, durationMonths: 3, minUptimePercentage: 20, marketplaceOn: true, source: "wallet_settings" });

  const fallback = resolveLicensePassTerms({});
  assert.deepEqual({ ...fallback }, { ...LICENSE_PASS_DEFAULT_TERMS, source: "portal_default" });

  // A source-observed literal default is used only for the missing field.
  const partial = resolveLicensePassTerms({ licenseSettings: { leaseDefaultDurationMonths: 6 } });
  assert.deepEqual({ ...partial }, { sharePercentage: 50, durationMonths: 6, minUptimePercentage: 30, marketplaceOn: false, source: "license_settings" });
});

test("requested terms are validated against the observed slider bounds", () => {
  const requested = resolveLicensePassTerms({ requested: { sharePercentage: 0, durationMonths: 1, minUptimePercentage: 100, marketplaceOn: false } });
  assert.deepEqual({ ...requested }, { sharePercentage: 0, durationMonths: 1, minUptimePercentage: 100, marketplaceOn: false, source: "portal_default" });
  assert.deepEqual(LICENSE_PASS_TERM_BOUNDS.durationMonths, { min: 1, max: 12 });
  assert.throws(() => resolveLicensePassTerms({ requested: { durationMonths: 13 } }), /LICENSE_PASS_DURATION_MONTHS_INVALID/);
  assert.throws(() => resolveLicensePassTerms({ requested: { durationMonths: 0 } }), /LICENSE_PASS_DURATION_MONTHS_INVALID/);
  assert.throws(() => resolveLicensePassTerms({ requested: { sharePercentage: 101 } }), /LICENSE_PASS_SHARE_PERCENTAGE_INVALID/);
  assert.throws(() => resolveLicensePassTerms({ requested: { minUptimePercentage: -1 } }), /LICENSE_PASS_MIN_UPTIME_PERCENTAGE_INVALID/);
  assert.throws(() => resolveLicensePassTerms({ requested: { marketplaceOn: "yes" } }), /LICENSE_PASS_MARKETPLACE_INVALID/);
  // The provider stores UNO share: a discoverable license cannot fall below 50% UNO.
  assert.throws(() => resolveLicensePassTerms({ requested: { sharePercentage: 45, marketplaceOn: true } }), /LICENSE_PASS_MARKETPLACE_SHARE_INVALID/);
});

test("write bodies use the exact source-observed keys and order", () => {
  const create = buildLicensePassCreateLeaseBody({ licenseId: "license_1", sharePercentage: 50, minUptimePercentage: 30, durationMonths: 2 });
  assert.deepEqual(Object.keys(create), ["durationMonths", "licenseId", "minUptimePercentage", "sharePercentage"]);
  assert.deepEqual(create, { durationMonths: 2, licenseId: "license_1", minUptimePercentage: 30, sharePercentage: 50 });
  assert.deepEqual(LICENSE_PASS_CREATE_LEASE_COMMAND.bodyKeys, Object.keys(create));
  assert.equal(LICENSE_PASS_CREATE_LEASE_COMMAND.path, "/rest/v1/rpc/licenses_create_license_lease");

  const settings = buildLicensePassSettingsBody({ licenseId: "license_1", sharePercentage: 50, minUptimePercentage: 30, durationMonths: 2, marketplaceOn: false });
  assert.deepEqual(Object.keys(settings), ["leaseDefaultDurationMonths", "leaseDefaultMinUptimePercentage", "leaseDefaultSharePercentage", "licenseId", "marketplaceOn"]);
  assert.deepEqual(LICENSE_PASS_SETTINGS_COMMAND.bodyKeys, Object.keys(settings));
  assert.equal(settings.marketplaceOn, false);

  assert.throws(() => buildLicensePassCreateLeaseBody({ licenseId: "../etc", durationMonths: 2, minUptimePercentage: 30, sharePercentage: 50 }), /LICENSE_PASS_TARGET_INVALID/);
});

test("wallet-inventory write gate follows source approval and every deployment flag", () => {
  assert.equal(WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED, true);
  assert.equal(LICENSE_PASS_WRITE_APPROVED, false);
  const env = { UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_ISSUING: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0" };
  assert.deepEqual({ ...walletInventoryLicensePassWriteGate({ env }) }, { enabled: true, reason: "ENABLED" });
  assert.equal(walletInventoryLicensePassWriteCommands({ env }).settingsCommand.liveAccepted, true);
  assert.equal(walletInventoryLicensePassWriteCommands({ env }).command.liveAccepted, true);
  assert.deepEqual({ ...walletInventoryLicensePassWriteGate({ env: { ...env, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" } }) }, { enabled: false, reason: "WRITES_FROZEN" });
  assert.deepEqual({ ...walletInventoryLicensePassWriteGate({ env: { ...env, NODEHUB_LICENSE_PASS_ISSUING: "0" } }) }, { enabled: false, reason: "ISSUING_NOT_OPTED_IN" });
  assert.deepEqual({ ...walletInventoryLicensePassWriteGate({ env: { NODEHUB_LICENSE_PASS_ISSUING: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0" } }) }, { enabled: false, reason: "LIVE_MUTATIONS_NOT_OPTED_IN" });
});

test("commands start disabled and need both gates", () => {
  assert.equal(LICENSE_PASS_WRITE_APPROVED, false);
  assert.equal(LICENSE_PASS_CREATE_LEASE_COMMAND.liveAccepted, false);
  assert.equal(LICENSE_PASS_SETTINGS_COMMAND.liveAccepted, false);
  for (const command of [LICENSE_PASS_SETTINGS_COMMAND, LICENSE_PASS_CREATE_LEASE_COMMAND]) {
    assert.equal(command.confirmationRequired, true);
    assert.equal(command.readbackRequired, true);
  }
  assert.deepEqual({ ...licensePassWriteGate() }, { enabled: false, reason: "WRITE_NOT_APPROVED" });
  assert.deepEqual({ ...licensePassWriteGate({ env: { UNETWORK_LIVE_MUTATIONS: "1" } }) }, { enabled: false, reason: "WRITE_NOT_APPROVED" });
  assert.deepEqual({ ...licensePassWriteGate({ approved: true }) }, { enabled: false, reason: "LIVE_MUTATIONS_NOT_OPTED_IN" });
  assert.deepEqual({ ...licensePassWriteGate({ approved: true, env: { UNETWORK_LIVE_MUTATIONS: "1" } }) }, { enabled: true, reason: "ENABLED" });
});

test("the default write path fails closed before any provider call", async () => {
  const calls = [];
  const outcome = writeLicensePassLease({
    selection: { licenseId: "license_1", sharePercentage: 50, minUptimePercentage: 30, durationMonths: 2, marketplaceOn: false },
    request: async (path) => { calls.push(path); },
    readback: async () => ownedRow({ isLeased: true }),
  });
  await assert.rejects(outcome, (error) => error.code === "LIVE_MUTATION_NOT_ACCEPTED" && error.status === 503);
  assert.deepEqual(calls, []);
});

test("an approved runtime flag still fails closed while the command is unaccepted", async () => {
  const calls = [];
  const outcome = writeLicensePassLease({
    enabled: true,
    selection: { licenseId: "license_1", sharePercentage: 50, minUptimePercentage: 30, durationMonths: 2, marketplaceOn: false },
    request: async (path) => { calls.push(path); },
    readback: async () => ownedRow({ isLeased: true }),
  });
  await assert.rejects(outcome, (error) => error.code === "LIVE_MUTATION_NOT_ACCEPTED");
  assert.deepEqual(calls, []);
});

function enabledHarness({ createMode = "ok", readbackRow = ownedRow({ isLeased: true, leaseId: "lease_1" }), readbackThrows = false } = {}) {
  const calls = [];
  const request = async (path, options) => {
    calls.push({ path, body: options.body });
    if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path && createMode === "throw") throw new Error("provider transport lost");
    if (path === LICENSE_PASS_SETTINGS_COMMAND.path && createMode === "settings-throw") throw new Error("provider transport lost");
  };
  const readback = async () => { calls.push({ path: "readback" }); if (readbackThrows) throw new Error("session unavailable"); return readbackRow; };
  return {
    calls,
    options: {
      enabled: true,
      command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
      settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
      selection: { licenseId: "license_1", sharePercentage: 50, minUptimePercentage: 30, durationMonths: 2, marketplaceOn: false },
      request,
      readback,
      now: NOW,
    },
  };
}

test("a lost write response is resolved by one owned readback and never retried", async () => {
  const harness = enabledHarness({ createMode: "throw" });
  const result = await writeLicensePassLease(harness.options);
  assert.equal(result.state, "verified");
  assert.equal(result.reason, "readback_confirmed");
  assert.equal(result.licenseId, "license_1");
  assert.equal(result.leaseId, "lease_1");
  assert.equal(result.leaseState, LICENSE_LEASE_STATE.LEASED_NO_DEVICE);
  assert.deepEqual({ ...result.attempt }, { settings: "ok", create: "failed" });
  assert.equal(result.checkedAt, "2026-09-16T00:00:00.000Z");
  // One settings call, one create call, one readback. No retry.
  assert.deepEqual(harness.calls.map((call) => call.path), [LICENSE_PASS_SETTINGS_COMMAND.path, LICENSE_PASS_CREATE_LEASE_COMMAND.path, "readback"]);
});

test("a written lease is unconfirmed until the row shows it", async () => {
  const stillFree = enabledHarness({ readbackRow: ownedRow() });
  const unconfirmed = await writeLicensePassLease(stillFree.options);
  assert.equal(unconfirmed.state, "unconfirmed");
  assert.equal(unconfirmed.reason, "readback_not_confirmed");
  assert.equal(unconfirmed.leaseState, LICENSE_LEASE_STATE.NOT_LEASED);

  const noReadback = enabledHarness({ readbackThrows: true });
  const lost = await writeLicensePassLease(noReadback.options);
  assert.equal(lost.state, "unconfirmed");
  assert.equal(lost.reason, "readback_not_confirmed");
  assert.equal(lost.readback, null);
  assert.equal(lost.leaseState, LICENSE_LEASE_STATE.UNKNOWN);
  assert.deepEqual(noReadback.calls.map((call) => call.path), [LICENSE_PASS_SETTINGS_COMMAND.path, LICENSE_PASS_CREATE_LEASE_COMMAND.path, "readback"]);
});

test("a failed settings save aborts the lease create instead of writing under unacknowledged terms", async () => {
  const harness = enabledHarness({ createMode: "settings-throw" });
  const result = await writeLicensePassLease(harness.options);
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "settings_write_failed");
  assert.deepEqual({ ...result.attempt }, { settings: "failed", create: "ok" });
  assert.deepEqual(harness.calls.map((call) => call.path), [LICENSE_PASS_SETTINGS_COMMAND.path]);
});

test("a lease that is awaiting claim counts as handed out", async () => {
  const harness = enabledHarness({ readbackRow: ownedRow({ leaseState: "awaiting_claim", isLeased: true }) });
  const result = await writeLicensePassLease(harness.options);
  assert.equal(result.state, "verified");
  assert.equal(result.leaseState, LICENSE_LEASE_STATE.AWAITING_CLAIM);
  // The create body carries only the exact source-observed keys.
  assert.deepEqual(harness.calls[1].body, { durationMonths: 2, licenseId: "license_1", minUptimePercentage: 30, sharePercentage: 50 });
  assert.deepEqual(harness.calls[0].body, { leaseDefaultDurationMonths: 2, leaseDefaultMinUptimePercentage: 30, leaseDefaultSharePercentage: 50, licenseId: "license_1", marketplaceOn: false });
});

test("a readback for a different license never verifies", async () => {
  const harness = enabledHarness({ readbackRow: ownedRow({ id: "license_2", isLeased: true }) });
  const result = await writeLicensePassLease(harness.options);
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.leaseId, null);
});

test("the license list read forwards only the observed lease-state values", () => {
  const build = (args) => JSON.parse(AUTHENTICATED_READ_CONTRACTS["licenses.list"].buildRequest(args).body);
  assert.deepEqual(build({ skip: 0, take: 20 }), { role: "uno", page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 });
  assert.deepEqual(build({ skip: 0, take: 20, leaseState: "not_leased" }), { role: "uno", page: 1, pageSize: 20, enabled: true, skip: 0, take: 20, leaseState: "not_leased" });
  for (const leaseState of ["awaiting_claim", "leased", "leased_no_device", "leased_device"]) {
    assert.equal(build({ skip: 0, take: 20, leaseState }).leaseState, leaseState);
  }
  assert.throws(() => build({ skip: 0, take: 20, leaseState: "activated" }), /UPSTREAM_LEASE_STATE_INVALID/);
  assert.throws(() => build({ skip: 0, take: 20, leaseState: "unknown" }), /UPSTREAM_LEASE_STATE_INVALID/);
});

test("the whole-account id read keeps its captured empty body and maps the RPC filter name", () => {
  const build = (args) => JSON.parse(AUTHENTICATED_READ_CONTRACTS["licenses.ids"].buildRequest(args).body);
  assert.deepEqual(build({}), {});
  assert.deepEqual(build({ leaseState: "not_leased" }), { p_lease_state: "not_leased" });
  assert.throws(() => build({ leaseState: "leased_two_devices" }), /UPSTREAM_LEASE_STATE_INVALID/);
});

test("license list rows accept the provider lease vocabulary and reject anything else", () => {
  assert.equal(assertLicenseList([{ id: "license_1", leaseState: "awaiting_claim" }])[0].leaseState, "awaiting_claim");
  assert.equal(assertLicenseList([{ id: "license_1" }])[0].leaseState, undefined);
  assert.deepEqual(assertLicenseList([{ id: "license_1", isLeased: false, isBound: false }])[0].isLeased, false);
  assert.throws(() => assertLicenseList([{ id: "license_1", leaseState: "activated" }]), /INVALID_SCHEMA_LICENSE_LEASE_STATE/);
});

test("a verified revoke returns only a live-bound pool hold to available", () => {
  const ended = { id: "license-1", isLeased: false, isBound: false, leaseTo: "2027-06-22T00:00:00.000Z" };
  const held = { licenseId: "license-1", widgetId: "lpw_test", state: "unavailable_already_leased", reservationId: null };
  assert.deepEqual(endedLeasePoolRelease({ row: ended, entry: held, nowMs: NOW() }), { widgetId: "lpw_test", licenseId: "license-1" });
  assert.equal(endedLeasePoolRelease({ row: ended, entry: { ...held, state: "disabled" }, nowMs: NOW() }), null);
  assert.equal(endedLeasePoolRelease({ row: ended, entry: { ...held, state: "assigned" }, nowMs: NOW() }), null);
  assert.equal(endedLeasePoolRelease({ row: { ...ended, isBound: true, nodeId: "node-1" }, entry: held, nowMs: NOW() }), null);
  assert.equal(endedLeasePoolRelease({ row: { ...ended, isLeased: true, leaseUserId: "operator-1" }, entry: held, nowMs: NOW() }), null);
});

test("the create-lease source route stays disabled with the exact observed body", () => {
  const route = SOURCE_ONLY_UPSTREAM_ROUTES["licenses.create-lease"];
  assert.equal(route.enabled, false);
  assert.equal(route.safety, "write-unknown");
  assert.match(route.requestShape, /durationMonths, licenseId, minUptimePercentage, sharePercentage/);
  assert.match(route.responseShape, /No data returned/);
});
