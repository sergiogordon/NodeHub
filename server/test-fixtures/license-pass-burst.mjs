// Actual service and SQL with synthetic provider callbacks. This fixture has no network client.
import { ProviderError } from "../provider-http.mjs";
import { createLicensePass } from "../license-pass.mjs";
import { createD1LicensePassStore } from "../storage/d1-license-pass-store.mjs";
import { createSqliteD1 } from "../storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../storage/migration-fixtures.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "../license-pass-provider.mjs";
import { LICENSE_PASS_BULK_COMMAND } from '../license-pass-bulk.mjs';
const ACCOUNT = "acct_synthetic_pilot";
export const SITE = "https://unetwork.crowncapitalventures.us";
export const START = Date.parse("2026-10-01T00:00:00.000Z");
const OWNER_WALLET = `0x${"a".repeat(40)}`;
const READY_POOL_ENV = { NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1", NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: "0", NODEHUB_GROK_LICENSE_PASS_READY_POOL: "1" };
export function d1ReadyHarness({ licenseCount = 4, failLicenseIds = new Set(), rowsPatch = () => {}, envPatch = {}, settingsFail = false, readbackFail = false, providerDelayMs = 0, dbOverride = null, preMigrated = false, storageKey = "5b".repeat(32), createBudget = Infinity, tenantId = ACCOUNT, ownerSubjectId = `owner-${tenantId}`, ownerWallet = OWNER_WALLET, faults = {}, groupData = [], sendReadyQueue = null, verifyRevocation = null, fakeSleep = false } = {}) {
  const rawDb = dbOverride ?? createSqliteD1();
  const metrics = { dbCalls: 0, sqlStatements: 0, batches: 0, settings: 0, createAttempts: 0, bulkCalls:0, readbacks: 0, targetReads: 0, sessions: 0, admissionChecks: 0 };
  const handle = stmt => ({ ...stmt, __source: stmt,
    bind: (...args) => handle(stmt.bind(...args)),
    all: async () => { metrics.dbCalls++; metrics.sqlStatements++; return stmt.all(); },
    first: async () => { metrics.dbCalls++; metrics.sqlStatements++; return stmt.first(); },
    run: async () => { metrics.dbCalls++; metrics.sqlStatements++; return stmt.run(); },
  });
  const db = { ...rawDb, prepare: sql => handle(rawDb.prepare(sql)), batch: async items => { metrics.dbCalls++; metrics.batches++; metrics.sqlStatements += items.length; return rawDb.batch(items.map(item => item.__source ?? item)); } };
  if (!preMigrated) db.exec(readMigrationSql());
  const store = createD1LicensePassStore({ db, storageKey });
  const rows = new Map(Array.from({ length: licenseCount }, (_, i) => [`synthetic-${i}`, {
    id: `synthetic-${i}`,
    ownerWalletAddress: ownerWallet,
    isLeased: false,
    isBound: false,
    flagged: false,
    inTransit: false,
    leaseFrom:null,leaseTo:null,deviceId:null,activationStartAt:null,activationEndAt:null,
  }]));
  rowsPatch(rows);
  const creates = [];
  const admissions = new Map();
  const leases = new Map();
  let clock = START;
  const dependencies = {
    store,
    sendReadyQueue,
    verifyRevocation,
    verifyReadyAdmission: async demand => {
      metrics.admissionChecks++;
      if (faults.admission) throw new Error('SYNTHETIC_ADMISSION_UNAVAILABLE');
      const accepted = admissions.get(demand.requestKey);
      const admitted = !!accepted && accepted.email === demand.email && accepted.tokenHash === demand.tokenHash
        && accepted.tenantId === demand.tenantId && accepted.widgetId === demand.widgetId;
      return admitted && faults.attestedLeadId ? { admitted: true, leadId: faults.attestedLeadId } : admitted;
    },
    env: { ...READY_POOL_ENV, ...envPatch },
    now: () => clock,
    ...(fakeSleep ? { sleep: async ms => { clock += ms; } } : {}),
    sessions: { requireSession: async () => ({ tenantId: tenantId, subjectId: ownerSubjectId, walletAddress: ownerWallet, accessToken: "tok" }) },
    readOwnedLicenses: async (session, ids, options) => faults.readOwnedLicenses ? faults.readOwnedLicenses(session, ids, options) : ids.map(id => rows.get(id)).filter(Boolean),
    readWalletPassOptions: async session => ({
      owner: { subjectId: session.subjectId, walletAddress: ownerWallet },
      groups: groupData,
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    readWalletInventory: async session => ({
      owner: { subjectId: session.subjectId, walletAddress: ownerWallet },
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
      groups: groupData,
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    validateWalletSelection: async (session, { licenseId, ownerWalletAddress }) => (metrics.targetReads++, {
      target: rows.get(licenseId) ? structuredClone(rows.get(licenseId)) : null,
      owner: { subjectId: session.subjectId, walletAddress: ownerWalletAddress },
      groups: groupData,
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 45,
        licenseLeaseDefaultDurationMonths: 12,
        licenseLeaseDefaultMinUptimePercentage: 50,
        licenseMarketplaceOn: false,
      },
    }),
    providerSessionForTenant: async () => (metrics.sessions++, {
      tenantId: tenantId,
      subjectId: ownerSubjectId,
      walletAddress: ownerWallet,
      accessToken: "tok",
    }),
    resolveTenantOwner: async () => ({ tenantId: tenantId, subjectId: ownerSubjectId, walletAddress: ownerWallet }),
    request: async (path, request) => {
      const intercepted = await faults.request?.(path, request);
      if (intercepted) return intercepted.value;
      if (path === LICENSE_PASS_SETTINGS_COMMAND.path) { metrics.settings++; if (settingsFail || faults.settings) throw new ProviderError("PROVIDER_HTTP_503", 503); }
      if (providerDelayMs) await new Promise(resolve => setTimeout(resolve, providerDelayMs));
      if (path === LICENSE_PASS_BULK_COMMAND.path) {
        metrics.bulkCalls++;
        await faults.beforeBulk?.(request);
        const results = request.body.license_ids.map(licenseId => {
          metrics.createAttempts++;
          if (metrics.createAttempts>createBudget) throw new ProviderError('PROVIDER_HTTP_429',429);
          if (failLicenseIds.has(licenseId) || leases.has(licenseId)) return {license_id:licenseId,success:false,lease_id:null,error:'SYNTHETIC_REJECTED'};
          const code = `SYNTHETIC-CODE-${tenantId}-${licenseId}`;
          const startAt = new Date(clock).toISOString(), endAt = new Date(clock+request.body.durationMonths*365.25/12*86400000).toISOString();
          creates.push(licenseId);
          leases.set(licenseId,{licenseId,leaseCode:code,sharePercentage:request.body.sharePercentage,minUptimePercentage:request.body.minUptimePercentage,startAt,endAt});
          Object.assign(rows.get(licenseId),{leaseFrom:startAt,leaseTo:endAt,leaseSettings:{sharePercentage:request.body.sharePercentage,
            durationMonths:request.body.durationMonths,minUptimePercentage:request.body.minUptimePercentage,marketplaceOn:request.body.marketplaceOn}});
          return {license_id:licenseId,success:true,lease_id:code,error:null};
        });
        if (faults.bulkError) throw new ProviderError(faults.bulkError,502);
        return faults.bulkResponse ? faults.bulkResponse(results,leases) : results;
      }
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) {
        metrics.createAttempts++;
        if (metrics.createAttempts > createBudget) throw new ProviderError("PROVIDER_HTTP_429",429);
        const licenseId = request.body.licenseId;
        if (failLicenseIds.has(licenseId)) {
          throw new ProviderError("PROVIDER_HTTP_400", 502);
        }
        if (leases.has(licenseId)) throw new ProviderError("PROVIDER_HTTP_400", 502);
        creates.push(licenseId);
        leases.set(licenseId, { licenseId, leaseCode: `SYNTHETIC-CODE-${tenantId}-${licenseId}`, sharePercentage: 45, minUptimePercentage: 50, startAt: new Date(clock).toISOString(), endAt: new Date(clock + 365.25 * 86400000).toISOString() });
      }
    },
    readLeaseCode: async (_session, id) => {
      metrics.readbacks++;
      await faults.beforeReadLease?.(id,metrics);
      if (faults.leaseReadOverride) return faults.leaseReadOverride(id, metrics);
      if (faults.rejectReadback && failLicenseIds.has(id) && metrics.createAttempts > 0) throw new ProviderError("PROVIDER_HTTP_503", 503);
      if ((readbackFail || faults.readback) && leases.has(id)) throw new ProviderError("PROVIDER_HTTP_503", 503);
      if (failLicenseIds.has(id)) return null;
      return structuredClone(leases.get(id) ?? null);
    },
    writeGate: () => ({ enabled: true, reason: "SYNTHETIC_TEST_ONLY" }),
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
    readPublishedInventory: async () => ({
      generation: 1,
      licenseIds: [...rows.keys()],
    }),
  };
  const feature = createLicensePass(dependencies);
  return {
    feature, env:dependencies.env,
    tenantId, ownerWallet, leases, faults, admissions, failLicenseIds, now: () => clock,
    newFeature: (overrides = {}) => createLicensePass({ ...dependencies, ...overrides }),
    newIsolate: () => createLicensePass({ ...dependencies, store:createD1LicensePassStore({db,storageKey}) }),
    metrics,
    resetMetrics: () => { for (const key in metrics) metrics[key] = 0; },
    store,
    db,
    creates,
    rows,
    advance: ms => { clock += ms; },
    close: () => db.close(),
  };
}

export async function openWalletPass(feature, { inventoryLimit = 4, tenantId = ACCOUNT, allowedOrigins = [SITE] } = {}) {
  const created = (await feature.ownerPassUpdate({ tenantId }, {
    action: "wallet-create",
    name: "Ready skip test",
    explicitOptIn: true,
    inventoryLimit,
    policy: { hardLimit: 0, allowedOrigins, passExpiresAt: null },
  })).data;
  const published = (await feature.ownerPassUpdate({ tenantId }, {
    action: "publish",
    widgetId: created.widget.widgetId,
    expectedRevision: created.widget.revision,
  })).data;
  const opened = (await feature.ownerPassUpdate({ tenantId }, {
    action: "open",
    widgetId: published.widget.widgetId,
    expectedRevision: published.widget.revision,
  })).data;
  await feature.ownerPassUpdate({ tenantId }, {
    action: "refresh-pool",
    widgetId: opened.widget.widgetId,
    expectedRevision: opened.widget.revision,
  });
  return { widget: opened.widget, token: published.token };
}

