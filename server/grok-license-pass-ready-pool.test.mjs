import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";
import {
  createGrokLicensePassReadyPool,
  grokLicensePassReadyPoolConfig,
  GROK_LICENSE_PASS_READY_LIMIT_ROUTE,
  GROK_LICENSE_PASS_REPLENISH_ROUTE,
  parseGrokLicensePassReadyLimitBody,
  parseGrokLicensePassReplenishBody,
} from "./grok-license-pass-ready-pool.mjs";
import { createLicensePass, LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX } from "./license-pass.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";
import { ProviderError } from "./provider-http.mjs";

const TENANT = "acct_synthetic_pilot";
const HMAC_TENANT = `acct_${"a".repeat(32)}`;
const SECRET = `secret-${"x".repeat(40)}`;
const WALLET = `0x${"a".repeat(40)}`;
const SITE = "https://partner.example";
const START = Date.parse("2026-10-01T00:00:00.000Z");
const WIDGET_NAME = "CCV ULO dispenser";
const context = { tenantId: TENANT };

function sessionFor(tenantId = TENANT) {
  return { tenantId, subjectId: `owner-${tenantId}`, walletAddress: WALLET, accessToken: "synthetic-provider-session" };
}

function d1Harness(options = {}) {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const store = createD1LicensePassStore({ db, storageKey: "5b".repeat(32) });
  const rows = new Map(Array.from({ length: options.licenseCount ?? 30 }, (_, i) => [`synthetic-${i}`, {
    id: `synthetic-${i}`,
    ownerWalletAddress: WALLET,
    isLeased: false,
    isBound: false,
    flagged: false,
    inTransit: false,
  }]));
  const writes = [];
  const leases = new Map();
  let clock = START;
  const inventorySnapshot = () => {
    const inventoryRows = [...rows.values()].filter(row => row.ownerWalletAddress?.toLowerCase() === WALLET);
    return {
      state: "ready",
      licenses: structuredClone(inventoryRows),
      coverage: {
        state: "complete",
        indexedCount: inventoryRows.length,
        providerTotal: inventoryRows.length,
        indexedAt: new Date(clock).toISOString(),
      },
    };
  };
  const walletSettings = {
    licenseLeaseDefaultSharePercentage: 45,
    licenseLeaseDefaultDurationMonths: 12,
    licenseLeaseDefaultMinUptimePercentage: 55,
    licenseMarketplaceOn: false,
  };
  const env = {
    NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
    NODEHUB_LICENSE_PASS_ISSUING: "1",
    UNETWORK_LIVE_MUTATIONS: "1",
    NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: "0",
    ...options.env,
  };
  const feature = createLicensePass({
    store,
    env,
    now: () => clock,
    sessions: { requireSession: async () => sessionFor() },
    readOwnedLicenses: async (_session, ids) => ids.map(id => rows.get(id)).filter(Boolean),
    readWalletPassOptions: async session => ({
      owner: { subjectId: session.subjectId, walletAddress: WALLET },
      groups: [],
      walletSettings,
    }),
    readWalletInventory: async () => ({
      owner: { subjectId: `owner-${TENANT}`, walletAddress: WALLET },
      snapshot: inventorySnapshot(),
      groups: [],
      walletSettings,
    }),
    validateWalletSelection: async (session, { licenseId, ownerWalletAddress }) => ({
      target: rows.get(licenseId) ? structuredClone(rows.get(licenseId)) : null,
      owner: { subjectId: session.subjectId, walletAddress: ownerWalletAddress },
      groups: [],
      walletSettings,
    }),
    providerSessionForTenant: async tenantId => sessionFor(tenantId),
    resolveTenantOwner: async tenantId => ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress: WALLET }),
    request: async (path, request) => {
      writes.push({ path, body: request.body });
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        const body = request.body;
        const termMs = 365.25 * 86400000;
        leases.set(body.licenseId, {
          licenseId: body.licenseId,
          leaseCode: `SYNTHETIC-CODE-${body.licenseId}`,
          sharePercentage: body.sharePercentage,
          minUptimePercentage: body.minUptimePercentage,
          startAt: new Date(clock).toISOString(),
          endAt: new Date(clock + termMs).toISOString(),
        });
      }
    },
    readLeaseCode: async (_session, id) => leases.get(id) ?? null,
    writeGate: () => ({ enabled: true, reason: "SYNTHETIC_TEST_ONLY" }),
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
    readPublishedInventory: async () => ({ generation: 1, licenseIds: [...rows.keys()] }),
  });
  const audit = [];
  const automation = createGrokLicensePassReadyPool({
    licensePass: feature,
    config: { grokSecret: SECRET, allowedHmacTenantIds: [TENANT], enabled: true },
    auditLog: { record: event => audit.push(event) },
  });
  return {
    feature,
    automation,
    store,
    writes,
    leases,
    rows,
    audit,
    advance: ms => { clock += ms; },
    close: () => db.close(),
  };
}

async function openWalletPass(feature, { name = WIDGET_NAME, inventoryLimit = 30 } = {}) {
  const created = (await feature.ownerPassUpdate(context, {
    action: "wallet-create",
    name,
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
  return { widget: opened.widget, token: published.token };
}

test("ready-limit body rejects out-of-band limits and foreign keys", () => {
  const base = { tenantId: HMAC_TENANT, widgetName: WIDGET_NAME, readyLeaseLimit: 25, expectedRevision: 1 };
  assert.equal(parseGrokLicensePassReadyLimitBody(base).readyLeaseLimit, 25);
  assert.throws(() => parseGrokLicensePassReadyLimitBody({ ...base, readyLeaseLimit: 51 }), /LICENSE_PASS_READY_LEASE_LIMIT_INVALID/);
  assert.throws(() => parseGrokLicensePassReadyLimitBody({ ...base, readyLeaseLimit: -1 }), /LICENSE_PASS_READY_LEASE_LIMIT_INVALID/);
  assert.throws(() => parseGrokLicensePassReadyLimitBody({ ...base, extra: true }), /LICENSE_PASS_READY_AUTOMATION_BODY_INVALID/);
  assert.equal(LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX, 50);
});

test("automation sets ready limit with revision checks and audit", async () => {
  const h = d1Harness();
  try {
    const { widget } = await openWalletPass(h.feature);
    assert.equal(widget.readyLeaseLimit, 0);
    const updated = await h.automation.setReadyLimit({
      tenantId: TENANT,
      widgetName: WIDGET_NAME,
      readyLeaseLimit: 25,
      expectedRevision: widget.revision,
    });
    assert.equal(updated.readyLeaseLimit, 25);
    assert.equal(updated.revision, widget.revision + 1);
    assert.equal(h.audit.at(-1)?.eventType, "license_pass_ready_limit_updated");
    await assert.rejects(() => h.automation.setReadyLimit({
      tenantId: TENANT,
      widgetName: WIDGET_NAME,
      readyLeaseLimit: 10,
      expectedRevision: widget.revision,
    }), error => error.code === "LICENSE_PASS_EDIT_CONFLICT");
  } finally { h.close(); }
});

test("replenish loops until the pool is full and respects the four-per-minute cap", async () => {
  const h = d1Harness({ licenseCount: 12 });
  try {
    const { widget } = await openWalletPass(h.feature);
    await h.automation.setReadyLimit({
      tenantId: TENANT,
      widgetName: WIDGET_NAME,
      readyLeaseLimit: 8,
      expectedRevision: widget.revision,
    });
    const first = await h.automation.replenish({ tenantId: TENANT, widgetName: WIDGET_NAME, maxRounds: 8 });
    assert.equal(first.created, 4);
    const second = await h.automation.replenish({ tenantId: TENANT, widgetName: WIDGET_NAME, maxRounds: 8 });
    assert.equal(second.created, 0);
    h.advance(61_000);
    const third = await h.automation.replenish({ tenantId: TENANT, widgetName: WIDGET_NAME, maxRounds: 8 });
    assert.equal(third.created, 4);
    assert.equal(third.readyCount, 8);
    const creates = h.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path);
    assert.equal(creates.length, 8);
    for (const write of creates) {
      assert.equal(write.body.durationMonths, 12);
      assert.equal(write.body.sharePercentage, 45);
      assert.equal(write.body.minUptimePercentage, 55);
    }
  } finally { h.close(); }
});

test("stocked existing codes are served before freshly created ready leases", async () => {
  const h = d1Harness({ licenseCount: 4 });
  try {
    const { widget, token } = await openWalletPass(h.feature);
    await h.automation.setReadyLimit({ tenantId: TENANT, widgetName: WIDGET_NAME, readyLeaseLimit: 2, expectedRevision: widget.revision });
    const stockedId = "synthetic-0";
    h.rows.set(stockedId, { ...h.rows.get(stockedId), leaseState: "awaiting_claim" });
    const stockedCode = "SYNTHETIC-EXISTING-STOCK";
    const termMs = 365.25 * 86400000;
    h.leases.set(stockedId, {
      licenseId: stockedId,
      leaseCode: stockedCode,
      sharePercentage: 45,
      minUptimePercentage: 55,
      startAt: new Date(START).toISOString(),
      endAt: new Date(START + termMs).toISOString(),
    });
    const revision = (await h.feature.ownerList(context, widget.widgetId)).data.widget.revision;
    const stocked = await h.feature.ownerPassUpdate(context, {
      action: "stock-existing",
      widgetId: widget.widgetId,
      expectedRevision: revision,
      licenseIds: [stockedId],
      exclusiveStock: true,
    });
    assert.deepEqual(stocked.data.stockResult, { imported: 1, verified: 0, rejected: [] });
    assert.equal(await h.store.countReadyLeases({ tenantId: TENANT, widgetId: widget.widgetId }), 1);
    h.advance(60_000);
    assert.equal((await h.automation.replenish({ tenantId: TENANT, widgetName: WIDGET_NAME, maxRounds: 1 })).created, 1);
    assert.equal(await h.store.countReadyLeases({ tenantId: TENANT, widgetId: widget.widgetId }), 2);
    const issued = await h.feature.request({
      widgetId: widget.widgetId,
      token,
      requestKey: "stock-first-claim",
      email: "visitor@example.test",
    }, { origin: SITE, clientKey: "stock-first" });
    assert.equal(issued.data.leaseCode, stockedCode);
    assert.equal(h.writes.filter(write => write.path === LICENSE_PASS_CREATE_LEASE_COMMAND.path).length, 1);
  } finally { h.close(); }
});

test("the signed routes reject missing auth and replay duplicate timestamps", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    DB: db,
    NODEHUB_STORAGE_KEY: "8b".repeat(32),
    UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
    NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
    NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: HMAC_TENANT,
    NODEHUB_GROK_LICENSE_PASS_READY_POOL: "1",
    NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
    NODEHUB_LICENSE_PASS_ISSUING: "1",
    UNETWORK_LIVE_MUTATIONS: "1",
    NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: "0",
  };
  const handler = createBffRequestHandler({ env, upstreamFetch: async () => Response.json({}) });
  const payload = { tenantId: HMAC_TENANT, widgetName: WIDGET_NAME, readyLeaseLimit: 25, expectedRevision: 1 };
  const raw = JSON.stringify(payload);
  const unsigned = await runNodeHandler(handler, new Request(`http://localhost:8787${GROK_LICENSE_PASS_READY_LIMIT_ROUTE}`, {
    method: "POST",
    headers: { host: "localhost:8787", "content-type": "application/json" },
    body: raw,
  }));
  assert.equal(unsigned.status, 401);
  const timestamp = Date.now();
  const headers = {
    host: "localhost:8787",
    "content-type": "application/json",
    "x-grok-timestamp": String(timestamp),
    "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "POST", path: GROK_LICENSE_PASS_READY_LIMIT_ROUTE, rawBody: raw }),
  };
  const first = await runNodeHandler(handler, new Request(`http://localhost:8787${GROK_LICENSE_PASS_READY_LIMIT_ROUTE}`, { method: "POST", headers, body: raw }));
  assert.notEqual(first.status, 401);
  const replay = await runNodeHandler(handler, new Request(`http://localhost:8787${GROK_LICENSE_PASS_READY_LIMIT_ROUTE}`, { method: "POST", headers, body: raw }));
  assert.equal(replay.status, 409);
  const replayBody = await replay.json();
  assert.equal(replayBody.error.code, "ULO_REPLY_GROK_REPLAY");
});

test("automation stays disabled unless NODEHUB_GROK_LICENSE_PASS_READY_POOL is set", async () => {
  const service = createGrokLicensePassReadyPool({
    licensePass: { setReadyLeaseLimitAutomation() {}, replenishReadyLeasePoolAutomation() {} },
    config: grokLicensePassReadyPoolConfig({ NODEHUB_GROK_LICENSE_PASS_READY_POOL: "0", NODEHUB_GROK_BOT_HMAC_SECRET: SECRET }),
  });
  await assert.rejects(
    () => service.setReadyLimit({ tenantId: TENANT, widgetName: WIDGET_NAME, readyLeaseLimit: 1, expectedRevision: 1 }),
    error => error instanceof ProviderError && error.code === "LICENSE_PASS_READY_AUTOMATION_DISABLED",
  );
});
