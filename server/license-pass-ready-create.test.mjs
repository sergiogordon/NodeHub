import assert from "node:assert/strict";
import test from "node:test";
import { ProviderError } from "./provider-http.mjs";
import {
  compareReadyLeaseCandidates,
  isReadyCreateProviderCooldownError,
  LICENSE_PASS_READY_CREATE_COOLDOWN_MS,
  logReadyCreateProviderFailure,
  sanitizeReadyCreateProviderFailure,
} from "./license-pass-ready-create.mjs";
import { createLicensePass, describeLeaseTermStart } from "./license-pass.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";

const ACCOUNT = "acct_synthetic_pilot";
const SITE = "https://partner.example";
const START = Date.parse("2026-10-01T00:00:00.000Z");
const OWNER_WALLET = `0x${"a".repeat(40)}`;
const READY_POOL_ENV = {
  NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0",
  NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
  NODEHUB_LICENSE_PASS_ISSUING: "1",
  UNETWORK_LIVE_MUTATIONS: "1",
  NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: "0",
  NODEHUB_GROK_LICENSE_PASS_READY_POOL: "1",
};
const context = { tenantId: ACCOUNT };

test("ready lease candidate priority prefers no observed lease end", () => {
  const now = START;
  const left = { entryId: "lpe_a", addedAt: "2026-01-01T00:00:00.000Z", observedLeaseEndAt: null };
  const right = { entryId: "lpe_b", addedAt: "2026-01-02T00:00:00.000Z", observedLeaseEndAt: "2027-06-01T00:00:00.000Z" };
  assert.ok(compareReadyLeaseCandidates(left, right, now) < 0);
});

test("sanitize ready create failures never echoes lease-shaped secrets", () => {
  const sanitized = sanitizeReadyCreateProviderFailure(new ProviderError("PROVIDER_HTTP_400", 502));
  assert.equal(sanitized.code, "PROVIDER_HTTP_400");
  assert.doesNotMatch(sanitized.message, /SYNTHETIC-CODE|lease/i);
});

test("provider client errors qualify for cooldown", () => {
  assert.equal(isReadyCreateProviderCooldownError(new ProviderError("PROVIDER_HTTP_400", 502)), true);
  assert.equal(isReadyCreateProviderCooldownError(new ProviderError("PROVIDER_HTTP_429", 429)), false);
});

test("ready create failure log is structured without lease codes", () => {
  const lines = [];
  const prior = console.log;
  console.log = value => lines.push(value);
  try {
    logReadyCreateProviderFailure({
      tenantId: ACCOUNT,
      widgetId: "widget_test_01",
      licenseId: "0x67d3deadbeef0000000000000000000000006dd7",
      error: new ProviderError("PROVIDER_HTTP_400", 502),
    });
  } finally {
    console.log = prior;
  }
  assert.equal(lines.length, 1);
  const payload = JSON.parse(lines[0]);
  assert.equal(payload.event, "license_pass_ready_create_failed");
  assert.equal(payload.providerCode, "PROVIDER_HTTP_400");
  assert.equal(payload.leaseCode, undefined);
  assert.ok(!JSON.stringify(payload).includes("SYNTHETIC"));
});

function d1ReadyHarness({ licenseCount = 4, failLicenseIds = new Set(), rowsPatch = () => {} } = {}) {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const store = createD1LicensePassStore({ db, storageKey: "5b".repeat(32) });
  const rows = new Map(Array.from({ length: licenseCount }, (_, i) => [`synthetic-${i}`, {
    id: `synthetic-${i}`,
    ownerWalletAddress: OWNER_WALLET,
    isLeased: false,
    isBound: false,
    flagged: false,
    inTransit: false,
  }]));
  rowsPatch(rows);
  const creates = [];
  let clock = START;
  const feature = createLicensePass({
    store,
    env: READY_POOL_ENV,
    now: () => clock,
    sessions: { requireSession: async () => ({ tenantId: ACCOUNT, subjectId: `owner-${ACCOUNT}`, walletAddress: OWNER_WALLET, accessToken: "tok" }) },
    readOwnedLicenses: async (_session, ids) => ids.map(id => rows.get(id)).filter(Boolean),
    readWalletPassOptions: async session => ({
      owner: { subjectId: session.subjectId, walletAddress: OWNER_WALLET },
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    readWalletInventory: async session => ({
      owner: { subjectId: session.subjectId, walletAddress: OWNER_WALLET },
      snapshot: {
        state: "ready",
        licenses: [...rows.values()],
        coverage: {
          state: "complete",
          indexedCount: rows.size,
          providerTotal: rows.size,
          indexedAt: new Date(clock).toISOString(),
        },
      },
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    validateWalletSelection: async (session, { licenseId, ownerWalletAddress }) => ({
      target: rows.get(licenseId) ? structuredClone(rows.get(licenseId)) : null,
      owner: { subjectId: session.subjectId, walletAddress: ownerWalletAddress },
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    providerSessionForTenant: async () => ({
      tenantId: ACCOUNT,
      subjectId: `owner-${ACCOUNT}`,
      walletAddress: OWNER_WALLET,
      accessToken: "tok",
    }),
    resolveTenantOwner: async () => ({ tenantId: ACCOUNT, subjectId: `owner-${ACCOUNT}`, walletAddress: OWNER_WALLET }),
    request: async (path, request) => {
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        const licenseId = request.body.licenseId;
        if (failLicenseIds.has(licenseId)) {
          throw new ProviderError("PROVIDER_HTTP_400", 502);
        }
        creates.push(licenseId);
      }
    },
    readLeaseCode: async (_session, id) => {
      if (failLicenseIds.has(id)) return null;
      return creates.includes(id) ? {
        licenseId: id,
        leaseCode: `SYNTHETIC-CODE-${id}`,
        sharePercentage: 45,
        minUptimePercentage: 50,
        startAt: new Date(clock).toISOString(),
        endAt: new Date(clock + 365.25 * 86400000).toISOString(),
      } : null;
    },
    writeGate: () => ({ enabled: true, reason: "SYNTHETIC_TEST_ONLY" }),
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
    readPublishedInventory: async () => ({
      generation: 1,
      licenseIds: [...rows.keys()],
    }),
  });
  return {
    feature,
    store,
    db,
    creates,
    rows,
    advance: ms => { clock += ms; },
    close: () => db.close(),
  };
}

async function openWalletPass(feature, { inventoryLimit = 4 } = {}) {
  const created = (await feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name: "Ready skip test",
    explicitOptIn: true,
    inventoryLimit,
    policy: { hardLimit: 0, allowedOrigins: [SITE], passExpiresAt: null },
  })).data;
  const published = (await feature.ownerPassUpdate(context, {
    action: "publish",
    widgetId: created.widget.widgetId,
    expectedRevision: created.widget.revision,
  })).data;
  const opened = (await feature.ownerPassUpdate(context, {
    action: "open",
    widgetId: published.widget.widgetId,
    expectedRevision: published.widget.revision,
  })).data;
  await feature.ownerPassUpdate(context, {
    action: "refresh-pool",
    widgetId: opened.widget.widgetId,
    expectedRevision: opened.widget.revision,
  });
  return { widget: opened.widget, token: published.token };
}

test("d1: confirmed provider 400 absence frees rejected capacity without overfilling", async () => {
  const h = d1ReadyHarness({ licenseCount: 4, failLicenseIds: new Set(["synthetic-0", "synthetic-1"]) });
  try {
    const { widget } = await openWalletPass(h.feature);
    const configured = (await h.feature.ownerPassUpdate(context, {
      widgetId: widget.widgetId,
      expectedRevision: widget.revision,
      action: "wallet-configure",
      explicitOptIn: true,
      inventoryLimit: 4,
      readyLeaseLimit: 2,
      groupOverrides: [],
      name: widget.name,
    })).data;
    await h.feature.ownerPassUpdate(context, {
      widgetId: configured.widget.widgetId,
      expectedRevision: configured.widget.revision,
      action: "refresh-pool",
    });
    // Deterministically encounter both failing writes before healthy stock.
    await h.db.prepare("UPDATE license_pass_pool SET added_at=? WHERE license_id IN ('synthetic-0','synthetic-1')").bind(new Date(START - 1000).toISOString()).run();
    const result = await h.feature.replenishReadyLeases({ maxCreates: 4, tenantId: ACCOUNT, widgetId: configured.widget.widgetId });
    assert.equal(result.created, 2);
    assert.deepEqual([...h.creates].sort(), ['synthetic-2','synthetic-3']);
    assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='rejected'").first()).n, 2);
    assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='uncertain'").first()).n, 0);
    assert.equal(await h.store.countReadyLeases({ tenantId: ACCOUNT, widgetId: configured.widget.widgetId }), 2);
    await h.feature.replenishReadyLeases({ maxCreates: 4, tenantId: ACCOUNT, widgetId: configured.widget.widgetId });
    assert.equal(h.creates.length, 2, 'the configured target remains the capacity ceiling');
  } finally { h.close(); }
});

test("d1: inventory with a future lease end is deprioritized for ready create", async () => {
  const h = d1ReadyHarness({
    licenseCount: 3,
    rowsPatch: (rows) => {
      rows.get("synthetic-0").leaseTo = "2027-06-01T00:00:00.000Z";
      rows.get("synthetic-0").leaseFrom = "2026-06-01T00:00:00.000Z";
    },
  });
  try {
    const { widget } = await openWalletPass(h.feature);
    const configured = (await h.feature.ownerPassUpdate(context, {
      widgetId: widget.widgetId,
      expectedRevision: widget.revision,
      action: "wallet-configure",
      explicitOptIn: true,
      inventoryLimit: 3,
      readyLeaseLimit: 1,
      groupOverrides: [],
      name: widget.name,
    })).data;
    await h.feature.ownerPassUpdate(context, {
      widgetId: configured.widget.widgetId,
      expectedRevision: configured.widget.revision,
      action: "refresh-pool",
    });
    h.db.prepare(
      "UPDATE license_pass_wallet_pool_facts SET observed_lease_end_at = ? WHERE tenant_id = ? AND widget_id = ? AND license_id = ?",
    ).bind("2027-06-01T00:00:00.000Z", ACCOUNT, configured.widget.widgetId, "synthetic-0").run();
    const ranked = await h.store.listReadyLeaseCandidates({
      tenantId: ACCOUNT,
      widgetId: configured.widget.widgetId,
      limit: 1,
      nowAt: new Date(START).toISOString(),
    });
    assert.notEqual(ranked[0]?.licenseId, "synthetic-0");
    await h.feature.replenishReadyLeases({ maxCreates: 1, tenantId: ACCOUNT, widgetId: configured.widget.widgetId });
    assert.notEqual(h.creates[0], "synthetic-0");
  } finally { h.close(); }
});

test("d1: live claim with an empty ready pool skips licenses on create cooldown", async () => {
  const h = d1ReadyHarness({ licenseCount: 3, failLicenseIds: new Set(["synthetic-0"]) });
  try {
    const { widget, token } = await openWalletPass(h.feature);
    await h.store.putReadyCreateCooldown({
      tenantId: ACCOUNT,
      licenseId: "synthetic-0",
      cooldownUntil: new Date(START + LICENSE_PASS_READY_CREATE_COOLDOWN_MS).toISOString(),
      reasonCode: "PROVIDER_HTTP_400",
      updatedAt: new Date(START).toISOString(),
    });
    const claim = await h.feature.request({
      widgetId: widget.widgetId,
      token,
      requestKey: "live-skip-cooldown",
      email: "visitor@example.com",
    }, { origin: SITE });
    assert.match(claim.data.leaseCode, /^SYNTHETIC-CODE-synthetic-[12]$/);
    assert.notEqual(claim.data.leaseCode, "SYNTHETIC-CODE-synthetic-0");
  } finally { h.close(); }
});

test("describeLeaseTermStart remains stable for ready-pool documentation", () => {
  const term = describeLeaseTermStart({
    startAt: "2026-10-01T00:00:00.000Z",
    endAt: "2027-10-01T00:00:00.000Z",
    claimedAt: "2026-10-02T00:00:00.000Z",
  });
  assert.equal(term.clock, "provider-create");
});
