import assert from "node:assert/strict";
import { test } from "node:test";
import {
  licensePassIssuingFrozenFromEnv,
  licensePassOwnerActionBlockedDuringIssuingFreeze,
  licensePassOwnerActivateBlockedDuringIssuingFreeze,
} from "./license-pass-issuing-freeze.mjs";
import { createInMemoryLicensePassStore, createLicensePass } from "./license-pass.mjs";

const TENANT = "acct_freeze_scope";
const WALLET = `0x${"e".repeat(40)}`;
const START = Date.parse("2026-10-16T12:00:00.000Z");

function walletFeature({ frozen = true } = {}) {
  const store = createInMemoryLicensePassStore();
  const rows = new Map([["license-1", { id: "license-1", ownerWalletAddress: WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false }]]);
  return createLicensePass({
    store,
    env: { NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: frozen ? "1" : "0" },
    now: () => START,
    sessions: { requireSession: async () => ({ tenantId: TENANT, subjectId: "owner-freeze", walletAddress: WALLET, accessToken: "token" }) },
    resolveTenantOwner: async () => ({ tenantId: TENANT, subjectId: "owner-freeze", walletAddress: WALLET }),
    readWalletPassOptions: async (session) => ({
      owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      groups: [],
      walletSettings: { licenseLeaseDefaultSharePercentage: 40, licenseLeaseDefaultDurationMonths: 6, licenseLeaseDefaultMinUptimePercentage: 35, licenseMarketplaceOn: false },
    }),
    readWalletInventory: async (session) => ({
      owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      snapshot: { state: "ready", licenses: [...rows.values()], coverage: { state: "complete", indexedCount: 1, providerTotal: 1, indexedAt: new Date(START).toISOString() } },
      groups: [],
      walletSettings: { licenseLeaseDefaultSharePercentage: 40, licenseLeaseDefaultDurationMonths: 6, licenseLeaseDefaultMinUptimePercentage: 35, licenseMarketplaceOn: false },
    }),
    validateWalletSelection: async () => ({ target: rows.get("license-1"), groups: [], walletSettings: {}, owner: { subjectId: "owner-freeze", walletAddress: WALLET } }),
    providerSessionForTenant: async () => ({ tenantId: TENANT, subjectId: "owner-freeze", walletAddress: WALLET, accessToken: "provider" }),
    writeGate: () => ({ enabled: false, reason: "WRITE_NOT_APPROVED" }),
  });
}

test("issuing freeze policy classifies owner actions", () => {
  assert.equal(licensePassIssuingFrozenFromEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), true);
  assert.equal(licensePassOwnerActivateBlockedDuringIssuingFreeze({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), true);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("wallet-create", { scalableMode: true }), false);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("wallet-configure", { scalableMode: true }), false);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("bind-token", { scalableMode: true }), false);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("publish", { scalableMode: true }), false);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("close", { scalableMode: true }), false);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("open", { scalableMode: true }), true);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("refresh-pool", { scalableMode: true }), true);
  assert.equal(licensePassOwnerActionBlockedDuringIssuingFreeze("publish", { scalableMode: false }), true);
});

test("wallet-create and token publish succeed while issuing freeze is on", async () => {
  const feature = walletFeature({ frozen: true });
  const created = await feature.ownerPassUpdate({ tenantId: TENANT }, {
    action: "wallet-create",
    name: "Frozen setup",
    explicitOptIn: true,
    inventoryLimit: 1000,
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  });
  assert.equal(created.data.widget.state, "closed");
  assert.equal(created.data.widget.hasToken, true);
  const widgetId = created.data.widget.widgetId;
  const rotated = await feature.ownerPassUpdate({ tenantId: TENANT }, {
    widgetId,
    action: "publish",
    expectedRevision: created.data.widget.revision,
    name: "Frozen setup",
  });
  assert.ok(rotated.data.token);
  await assert.rejects(() => feature.ownerPassUpdate({ tenantId: TENANT }, {
    widgetId,
    action: "open",
    expectedRevision: rotated.data.widget.revision,
  }), (error) => error.code === "LICENSE_PASS_WRITES_FROZEN" && error.status === 503);
});
