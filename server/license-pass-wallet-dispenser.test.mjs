import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED,
  walletInventoryLicensePassWriteGate,
} from "./license-pass-provider.mjs";
import { createLicensePass, createInMemoryLicensePassStore, hashLicensePassClaim } from "./license-pass.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";

const TENANT_A = "acct_wallet_dispenser_a";
const TENANT_B = "acct_wallet_dispenser_b";
const SITE_A = "https://tenant-a.example";
const SITE_B = "https://tenant-b.example";
const WALLET_A = `0x${"c".repeat(40)}`;
const WALLET_B = `0x${"d".repeat(40)}`;
const START = Date.parse("2026-10-15T12:00:00.000Z");

function featureFor(tenantId, walletAddress, origin, { licenseCount = 4, env = {}, writeGate = null, useDeploymentCommands = false, store = createInMemoryLicensePassStore() } = {}) {
  const rows = new Map(Array.from({ length: licenseCount }, (_, index) => [
    `license-${tenantId}-${index}`,
    { id: `license-${tenantId}-${index}`, ownerWalletAddress: walletAddress, isLeased: false, isBound: false, flagged: false, inTransit: false },
  ]));
  return createLicensePass({
    store,
    env: { NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", ...env },
    now: () => START,
    sessions: { requireSession: async () => ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress, accessToken: "token" }) },
    resolveTenantOwner: async id => ({ tenantId: id, subjectId: `owner-${id}`, walletAddress: id === TENANT_A ? WALLET_A : WALLET_B }),
    readWalletPassOptions: async (session) => ({
      owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 40,
        licenseLeaseDefaultDurationMonths: 6,
        licenseLeaseDefaultMinUptimePercentage: 35,
        licenseMarketplaceOn: false,
      },
    }),
    readWalletInventory: async (session) => {
      const inventoryRows = [...rows.values()].filter(row => row.ownerWalletAddress === session.walletAddress);
      return {
        owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
        snapshot: {
          state: "ready",
          licenses: structuredClone(inventoryRows),
          coverage: { state: "complete", indexedCount: inventoryRows.length, providerTotal: inventoryRows.length, indexedAt: new Date(START).toISOString() },
        },
        groups: [],
        walletSettings: {
          licenseLeaseDefaultSharePercentage: 40,
          licenseLeaseDefaultDurationMonths: 6,
          licenseLeaseDefaultMinUptimePercentage: 35,
          licenseMarketplaceOn: false,
        },
      };
    },
    validateWalletSelection: async (session, { licenseId, ownerWalletAddress }) => ({
      target: rows.get(licenseId)?.ownerWalletAddress === session.walletAddress ? structuredClone(rows.get(licenseId)) : null,
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 40,
        licenseLeaseDefaultDurationMonths: 6,
        licenseLeaseDefaultMinUptimePercentage: 35,
        licenseMarketplaceOn: false,
      },
      owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
    }),
    providerSessionForTenant: async tenantId => ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress: tenantId === TENANT_A ? WALLET_A : WALLET_B, accessToken: "provider" }),
    request: async (path, request) => {
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        const body = request.body;
        rows.set(body.licenseId, { ...rows.get(body.licenseId), isLeased: true, isBound: false, issuedShare: body.sharePercentage, issuedUptime: body.minUptimePercentage });
      }
    },
    readPublishedInventory: async () => ({
      generation: 1,
      licenseIds: [...rows.values()].filter(row => row.isLeased !== true && row.isBound !== true).map(row => row.id),
    }),
    readLeaseCode: async (_session, licenseId) => {
      const row = rows.get(licenseId);
      if (!row?.issuedShare) return null;
      return {
        licenseId,
        leaseCode: `CODE-${licenseId}`,
        sharePercentage: row.issuedShare,
        minUptimePercentage: row.issuedUptime,
        startAt: new Date(START).toISOString(),
        endAt: new Date(START + 86400000).toISOString(),
      };
    },
    ...(useDeploymentCommands
      ? { writeGate }
      : {
        writeGate: writeGate ?? (() => ({ enabled: true, reason: "TEST" })),
        settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
        command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
      }),
  });
}

async function openWalletDispenser(feature, tenantId, origin, allowedOrigins = [origin]) {
  const created = await feature.ownerPassUpdate({ tenantId }, {
    action: "wallet-create",
    name: "Public dispenser",
    explicitOptIn: true,
    inventoryLimit: 1000,
    policy: { hardLimit: 0, allowedOrigins, passExpiresAt: null },
  });
  const widgetId = created.data.widget.widgetId;
  const published = (await feature.ownerPassUpdate({ tenantId }, { widgetId, action: "publish", expectedRevision: created.data.widget.revision })).data.token;
  await feature.ownerPassUpdate({ tenantId }, { widgetId, action: "open", expectedRevision: created.data.widget.revision + 1 });
  const config = (await feature.ownerList({ tenantId }, widgetId)).data.passes.find(row => row.widgetId === widgetId);
  return { widgetId, token: published, config };
}

test("wallet inventory provider gate arms only with source approval and deployment flags", () => {
  assert.equal(WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED, true);
  const armed = { UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_ISSUING: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0" };
  assert.equal(walletInventoryLicensePassWriteGate({ env: armed }).enabled, true);
  assert.equal(walletInventoryLicensePassWriteGate({ env: { ...armed, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" } }).enabled, false);
  assert.equal(walletInventoryLicensePassWriteGate({ env: { ...armed, NODEHUB_LICENSE_PASS_ISSUING: "0" } }).enabled, false);
});

const CCV_ORIGIN = "https://unetwork.crowncapitalventures.us";
const ARMED_ENV = {
  NODEHUB_LICENSE_PASS_ISSUING: "1",
  NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0",
  UNETWORK_LIVE_MUTATIONS: "1",
};
const deploymentWriteGate = ({ env, scalable = false } = {}) => scalable
  ? walletInventoryLicensePassWriteGate({ env })
  : { enabled: false, reason: "WRITE_NOT_APPROVED" };

test("owner list selects the wallet dispenser when an older manual pass is also stored", async () => {
  const store = createInMemoryLicensePassStore();
  const olderWidgetId = "lpw_older_manual_pass";
  await store.writeDefinition({
    tenantId: TENANT_A,
    widgetId: olderWidgetId,
    name: "Older manual pass",
    terms: "One manual pass.",
    sharePercentage: 50,
    durationMonths: 2,
    minUptimePercentage: 30,
    marketplaceOn: false,
    policyVersion: 2,
    hardLimit: 1,
    allowedOrigins: [SITE_A],
    passExpiresAt: null,
    scalableMode: false,
    explicitOptIn: false,
    inventoryLimit: 1000,
    inventoryRevision: 1,
    groupOverrides: [],
    state: "closed",
    tokenHash: "ab".repeat(32),
    tokenIssuedAt: "2026-10-13T02:18:22.112Z",
    createdAt: "2026-10-13T02:18:22.112Z",
    updatedAt: "2026-10-13T18:12:06.121Z",
    legacy: false,
  }, 0);
  const feature = featureFor(TENANT_A, WALLET_A, SITE_A, { store, env: ARMED_ENV, writeGate: deploymentWriteGate, useDeploymentCommands: true });
  const created = await feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    action: "wallet-create",
    name: "License dispenser",
    explicitOptIn: true,
    inventoryLimit: 1000,
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  });
  const dispenserId = created.data.widget.widgetId;
  const before = await store.readConfigByWidget(dispenserId);
  const listed = await feature.ownerList({ tenantId: TENANT_A });
  const after = await store.readConfigByWidget(dispenserId);
  const older = await feature.ownerList({ tenantId: TENANT_A }, olderWidgetId);
  assert.equal(listed.data.walletModeEnabled, true);
  assert.equal(listed.data.passes.filter(pass => pass.scalableMode === true).length, 1);
  assert.equal(listed.data.widget.widgetId, dispenserId);
  assert.equal(listed.data.widget.scalableMode, true);
  assert.equal(listed.data.widget.state, "closed");
  assert.equal(older.data.widget.widgetId, olderWidgetId);
  assert.equal(older.data.widget.scalableMode, false);
  assert.equal(after.state, before.state);
  assert.equal(after.revision, before.revision);
  assert.equal(after.tokenHash, before.tokenHash);
});

test("an empty origin list accepts a server-side request once issuance is armed", async () => {
  const feature = featureFor(TENANT_A, WALLET_A, CCV_ORIGIN, {
    env: ARMED_ENV,
    writeGate: deploymentWriteGate,
    useDeploymentCommands: true,
  });
  const pass = await openWalletDispenser(feature, TENANT_A, CCV_ORIGIN, []);
  const listed = await feature.ownerList({ tenantId: TENANT_A }, pass.widgetId);
  assert.equal(listed.data.writeGate.enabled, true);
  assert.equal(listed.data.writeGate.reason, "ENABLED");
  assert.equal((await feature.publicWidget(pass.widgetId, {})).data.available, true);
  assert.equal((await feature.publicWidget(pass.widgetId, { origin: CCV_ORIGIN })).data.available, true);
  const issued = await feature.request({
    widgetId: pass.widgetId,
    token: pass.token,
    requestKey: "ccv-server-request-key-0001",
    email: "owner@example.test",
  }, { clientKey: "ccv-server" });
  assert.match(issued.data.leaseCode, /^CODE-license-/);
});

test("the issuance freeze still blocks opening a wallet pass", async () => {
  const feature = featureFor(TENANT_A, WALLET_A, CCV_ORIGIN, {
    env: { ...ARMED_ENV, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" },
    writeGate: deploymentWriteGate,
    useDeploymentCommands: true,
  });
  const created = await feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    action: "wallet-create",
    name: "Frozen dispenser",
    explicitOptIn: true,
    inventoryLimit: 1000,
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  });
  await assert.rejects(() => feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    widgetId: created.data.widget.widgetId,
    action: "open",
    expectedRevision: created.data.widget.revision,
  }), error => error.code === "LICENSE_PASS_WRITES_FROZEN" && error.status === 503);
});

test("two tenants requesting concurrently never share pool rows or wallets", async () => {
  const featureA = featureFor(TENANT_A, WALLET_A, SITE_A);
  const featureB = featureFor(TENANT_B, WALLET_B, SITE_B);
  const passA = await openWalletDispenser(featureA, TENANT_A, SITE_A);
  const passB = await openWalletDispenser(featureB, TENANT_B, SITE_B);
  const bodyA = { widgetId: passA.widgetId, token: passA.token, requestKey: "request-key-tenant-a-aaaa", email: "visitor-a@example.test" };
  const bodyB = { widgetId: passB.widgetId, token: passB.token, requestKey: "request-key-tenant-b-bbbb", email: "visitor-b@example.test" };
  const [issuedA, issuedB] = await Promise.all([
    featureA.request(bodyA, { origin: SITE_A, clientKey: "client-a" }),
    featureB.request(bodyB, { origin: SITE_B, clientKey: "client-b" }),
  ]);
  assert.notEqual(issuedA.data.leaseCode, issuedB.data.leaseCode);
  assert.match(issuedA.data.leaseCode, /^CODE-license-acct_wallet_dispenser_a-/);
  assert.match(issuedB.data.leaseCode, /^CODE-license-acct_wallet_dispenser_b-/);
});

test("public scalable requests dedupe on request key plus email", async () => {
  const feature = featureFor(TENANT_A, WALLET_A, SITE_A);
  const pass = await openWalletDispenser(feature, TENANT_A, SITE_A);
  const body = { widgetId: pass.widgetId, token: pass.token, requestKey: "request-key-email-dedupe-aa", email: "same-visitor@example.test" };
  const first = await feature.request(body, { origin: SITE_A, clientKey: "dedupe-client" });
  const second = await feature.request(body, { origin: SITE_A, clientKey: "dedupe-client-retry" });
  assert.equal(second.data.leaseCode, first.data.leaseCode);
  const otherEmail = await feature.request({ ...body, email: "other-visitor@example.test" }, { origin: SITE_A, clientKey: "other-email" });
  assert.notEqual(otherEmail.data.leaseCode, first.data.leaseCode);
  const claimHash = await hashLicensePassClaim({ requestKey: body.requestKey, email: body.email, emailScoped: true });
  assert.equal(claimHash.length, 64);
});

test("bind-token sets hash without minting and matching bind does not rotate", async () => {
  const feature = featureFor(TENANT_A, WALLET_A, SITE_A);
  const created = await feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    action: "wallet-create",
    name: "Bind token pass",
    explicitOptIn: true,
    inventoryLimit: 100,
    policy: { hardLimit: 0, allowedOrigins: [SITE_A], passExpiresAt: null },
  });
  const widgetId = created.data.widget.widgetId;
  const mintedToken = created.data.token;
  assert.equal(typeof mintedToken, "string");
  const rebound = await feature.ownerPassUpdate({ tenantId: TENANT_A }, { widgetId, action: "bind-token", token: mintedToken, expectedRevision: created.data.widget.revision });
  assert.equal(rebound.data.widget.hasToken, true);
  assert.equal(rebound.data.token ?? null, null);
  await assert.rejects(() => feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    widgetId,
    action: "bind-token",
    token: "wrong-token-value-000000",
    expectedRevision: rebound.data.widget.revision,
  }), error => error.code === "LICENSE_PASS_TOKEN_INVALID");
  const rotated = (await feature.ownerPassUpdate({ tenantId: TENANT_A }, { widgetId, action: "publish", expectedRevision: rebound.data.widget.revision })).data;
  assert.equal(typeof rotated.token, "string");
  const reboundRotated = await feature.ownerPassUpdate({ tenantId: TENANT_A }, { widgetId, action: "bind-token", token: rotated.token, expectedRevision: rotated.widget.revision });
  assert.equal(reboundRotated.data.widget.hasToken, true);
  const opened = await feature.ownerPassUpdate({ tenantId: TENANT_A }, { widgetId, action: "open", expectedRevision: reboundRotated.data.widget.revision });
  const issued = await feature.request({
    widgetId,
    token: rotated.token,
    requestKey: "bind-token-claim-key-aaaa",
    email: "bind-token@example.test",
  }, { origin: SITE_A, clientKey: "bind-token-client" });
  assert.match(issued.data.leaseCode, /^CODE-license-acct_wallet_dispenser_a-/);
});

test("owner wallet binding rejects client-supplied owner fields", async () => {
  const feature = featureFor(TENANT_A, WALLET_A, SITE_A);
  await assert.rejects(() => feature.ownerPassUpdate({ tenantId: TENANT_A }, {
    action: "wallet-create",
    name: "Forged owner",
    explicitOptIn: true,
    ownerWalletAddress: WALLET_B,
    policy: { hardLimit: 0, allowedOrigins: [SITE_A], passExpiresAt: null },
  }), error => error.code === "LICENSE_PASS_REQUEST_INVALID");
});
