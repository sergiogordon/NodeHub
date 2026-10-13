import assert from "node:assert/strict";
import { test } from "node:test";
import { CAP1_PILOT_ORIGIN } from "./license-pass-cap1-pilot.mjs";
import { licensePassIssuingEnabledFromEnv } from "./bff.mjs";
import { assertPassPilot } from "./license-pass-policy.mjs";
import {
  assertGeneralUseLicenses,
  assertGeneralUsePolicy,
  assertGeneralUsePool,
  GENERAL_USE_LIMITS,
  GENERAL_USE_TERMS,
  generalUseIssuingEnabledFromEnv,
  LICENSE_PASS_GENERAL_USE_APPROVED,
  parseGeneralUseProfiles,
  parseGeneralUseRollout,
} from "./license-pass-general-use.mjs";

const NOW = Date.parse("2026-10-13T00:00:00.000Z");
const TENANT = `acct_${"a".repeat(32)}`;
const WIDGET = `lpw_${"b".repeat(32)}`;
const LICENSE_A = `0x${"a".repeat(64)}`;
const LICENSE_B = `0x${"b".repeat(64)}`;
const EXPIRY = new Date(NOW + 14 * 24 * 60 * 60 * 1000).toISOString();

function profile(overrides = {}) {
  return {
    tenantId: TENANT,
    widgetId: WIDGET,
    licenseIds: [LICENSE_A, LICENSE_B],
    hardLimit: 2,
    expiresAt: EXPIRY,
    origin: CAP1_PILOT_ORIGIN,
    ...overrides,
  };
}

function environment(profiles = [profile()], extra = {}) {
  return {
    NODEHUB_LICENSE_PASS_GENERAL_USE: "1",
    NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: JSON.stringify({ admissionLimit: 50, expiresAt: EXPIRY }),
    NODEHUB_LICENSE_PASS_GENERAL_PROFILES: JSON.stringify(profiles),
    NODEHUB_LICENSE_PASS_ISSUING: "1",
    UNETWORK_LIVE_MUTATIONS: "1",
    ...extra,
  };
}

function config(overrides = {}) {
  return {
    tenantId: TENANT,
    widgetId: WIDGET,
    policyVersion: 2,
    hardLimit: 2,
    allowedOrigins: [CAP1_PILOT_ORIGIN],
    passExpiresAt: EXPIRY,
    ...GENERAL_USE_TERMS,
    ...overrides,
  };
}

test("general use requires a separate source approval and all exact runtime gates", () => {
  const env = environment();
  assert.equal(LICENSE_PASS_GENERAL_USE_APPROVED, false);
  assert.equal(generalUseIssuingEnabledFromEnv(env, NOW), false);
  assert.equal(generalUseIssuingEnabledFromEnv(env, NOW, { approved: true }), true);
  assert.equal(licensePassIssuingEnabledFromEnv(env), false);
  assert.throws(() => assertPassPilot(config(), env, NOW), error => error.code === "LICENSE_PASS_GENERAL_USE_NOT_ALLOWED");
  assert.equal(assertPassPilot(config(), env, NOW, { approved: true }).mode, "general");
  assert.throws(() => assertPassPilot(config(), { ...env, NODEHUB_LICENSE_PASS_CAP1_PILOT: "1" }, NOW), error => error.code === "LICENSE_PASS_PILOT_MODE_CONFLICT");
  for (const patch of [
    { NODEHUB_LICENSE_PASS_GENERAL_USE: "true" },
    { NODEHUB_LICENSE_PASS_ISSUING: "0" },
    { UNETWORK_LIVE_MUTATIONS: "0" },
    { NODEHUB_LICENSE_PASS_CAP1_PILOT: "1" },
  ]) {
    const disabled = { ...env, ...patch };
    assert.equal(generalUseIssuingEnabledFromEnv(disabled, NOW, { approved: true }), false);
  }
  assert.equal(generalUseIssuingEnabledFromEnv({ ...env, NODEHUB_LICENSE_PASS_GENERAL_PROFILES: "{" }, NOW, { approved: true }), false);
});

test("profiles pin exact owners, widgets, inventory, terms, origin and selected rollout expiry", () => {
  const parsed = parseGeneralUseProfiles(environment(), NOW);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], { ...profile(), ...GENERAL_USE_TERMS });
  const authorized = assertGeneralUsePolicy(environment(), config(), NOW, { approved: true });
  assert.equal(authorized.widgetId, WIDGET);
  assertGeneralUseLicenses(authorized, [LICENSE_A, LICENSE_B]);
  assertGeneralUsePool(authorized, [{ licenseId: LICENSE_A }, { licenseId: LICENSE_B }]);

  for (const override of [
    { tenantId: `acct_${"c".repeat(32)}` },
    { widgetId: `lpw_${"c".repeat(32)}` },
    { hardLimit: 1 },
    { passExpiresAt: new Date(NOW + 15 * 24 * 60 * 60 * 1000).toISOString() },
  ]) {
    const mismatched = { ...config(), ...override };
    assert.throws(() => assertGeneralUsePolicy(environment(), mismatched, NOW, { approved: true }));
  }
  assert.throws(() => assertGeneralUsePolicy(environment(), config({ sharePercentage: 50 }), NOW, { approved: true }));
  assert.throws(() => assertGeneralUsePolicy(environment([profile({ origin: "https://example.org" })]), config(), NOW, { approved: true }));
  assert.throws(() => assertGeneralUseLicenses(authorized, [LICENSE_A, `0x${"c".repeat(64)}`]));
  assert.throws(() => assertGeneralUsePool(authorized, [{ licenseId: LICENSE_A }, { licenseId: `0x${"c".repeat(64)}` }]));
  assert.throws(() => assertGeneralUsePool(authorized, [{ licenseId: LICENSE_A }, { licenseId: LICENSE_A }]));
});

test("profile parser rejects duplicates and inventories or admissions above explicit bounds", () => {
  assert.throws(() => parseGeneralUseProfiles(environment([
    profile(), profile({ widgetId: `lpw_${"c".repeat(32)}`, licenseIds: [LICENSE_A] }),
  ]), NOW));
  assert.throws(() => parseGeneralUseProfiles(environment([profile({ licenseIds: Array(26).fill(LICENSE_A) })]), NOW));
  assert.throws(() => parseGeneralUseProfiles(environment([profile({ hardLimit: 3 })]), NOW));
  assert.throws(() => parseGeneralUseProfiles(environment([profile({ expiresAt: new Date(NOW + 31 * 24 * 60 * 60 * 1000).toISOString() })]), NOW));
  const tooMany = Array.from({ length: 5 }, (_, index) => profile({
    widgetId: `lpw_${String(index + 1).padStart(32, "0")}`,
    licenseIds: Array.from({ length: 11 }, (_, offset) => `0x${String(index * 11 + offset + 1).padStart(64, "0")}`),
    hardLimit: 11,
  }));
  assert.throws(() => parseGeneralUseProfiles(environment(tooMany), NOW));
  assert.equal(GENERAL_USE_LIMITS.maxProfiles, 5);
  assert.equal(parseGeneralUseRollout(environment(), NOW).admissionLimit, 50);
});

test("rollout budget and renewal dates are explicit, and pilot inventory stays disjoint", () => {
  assert.throws(() => parseGeneralUseProfiles(environment([], { NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: undefined }), NOW));
  assert.throws(() => parseGeneralUseProfiles(environment([profile()], { NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: JSON.stringify({ admissionLimit: 1, expiresAt: EXPIRY }) }), NOW));
  for (const patch of [{ NODEHUB_LICENSE_PASS_PILOT_WIDGET: WIDGET }, { NODEHUB_LICENSE_PASS_PILOT_LICENSE: LICENSE_A }]) {
    assert.throws(() => parseGeneralUseProfiles(environment([profile()], patch), NOW));
  }
  const renewed = new Date(NOW + 365 * 86400000).toISOString();
  const env = environment([profile({ expiresAt: renewed })], { NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: JSON.stringify({ admissionLimit: 2, expiresAt: renewed }) });
  assert.equal(parseGeneralUseProfiles(env, NOW)[0].expiresAt, renewed, "renewal is explicit, without an implicit 30-day ceiling");
  assert.throws(() => parseGeneralUseRollout(environment([], { NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT: JSON.stringify({ admissionLimit: 101, expiresAt: EXPIRY }) }), NOW));
});

test("expired profiles are recovery-only and never authorize new admissions", () => {
  const expired = environment([profile({ expiresAt: new Date(NOW - 1000).toISOString() })]);
  assert.throws(() => parseGeneralUseProfiles(expired, NOW));
  assert.equal(parseGeneralUseProfiles(expired, NOW, { allowExpired: true })[0].expiresAt, new Date(NOW - 1000).toISOString());
});
