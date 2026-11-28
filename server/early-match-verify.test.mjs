import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveUloMicros } from "../src/lib/license-share.ts";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations } from "./storage/migration-fixtures.mjs";
import { createD1IntegrationTokenStore, createMemoryIntegrationTokenStore } from "./storage/d1-integration-token-store.mjs";
import { createD1EarlyMatchInventoryStore, createMemoryEarlyMatchInventoryStore } from "./storage/d1-early-match-inventory-store.mjs";
import { EARLY_MATCH_EARNINGS_FORMULA, EARLY_MATCH_EVIDENCE_BASIS, createEarlyMatchIntegration, estimateUloMicros, hashIntegrationToken } from "./early-match-verify.mjs";

const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
const wallet = "0xabc0000000000000000000000000000000000001";
const licenseId = "0x7abe9c4e0249d47ee41a1e46c975858aba42107a4df993edef748d016ceba8b1";
const otherId = "0x0b2f40245d7bbe8b01eda815e7b7651130157f5ec7838c293a97aef3a0ec3804";
const leaseId = "lease-current";
const ulo = "ulo-operator-1";
const split = { unoPercentage: 45, uloPercentage: 55, source: "active-lease" };

function license(id, leaseUserId = ulo, extra = {}) {
  return { id, ownerWalletAddress: wallet, leaseId, leaseUserId, leaseSharePercentage: 45, leaseFrom: "2026-01-01T00:00:00.000Z", leaseTo: "2026-07-01T00:00:00.000Z", isLeased: true, ...extra };
}

function allocation(id, amountMicros, type = "license_owner", licenseLeaseId = leaseId) {
  return { id, type, amountMicros, userId: "subject", licenseId, licenseLeaseId, createdAt: "2026-09-30T10:00:00.000Z", completedAt: "2026-09-30T23:30:00.000Z", availableAt: null };
}

test("ULO estimate uses the owner allocation times the current ULO share", () => {
  assert.equal(EARLY_MATCH_EARNINGS_FORMULA.includes("uloPercentage / unoPercentage"), true);
  assert.equal(estimateUloMicros("4500000", split), 5500000n);
  assert.equal(estimateUloMicros("4500000", split), deriveUloMicros("4500000", split));
  assert.equal(estimateUloMicros("4550000", { unoPercentage: 45.5, uloPercentage: 54.5 }), deriveUloMicros("4550000", { unoPercentage: 45.5, uloPercentage: 54.5 }));
  assert.equal(estimateUloMicros("-1", { unoPercentage: 40, uloPercentage: 60 }), deriveUloMicros("-1", { unoPercentage: 40, uloPercentage: 60 }));
  assert.equal(estimateUloMicros("1", { unoPercentage: 0, uloPercentage: 100 }), null);
});

function harness(state) {
  const store = createMemoryIntegrationTokenStore();
  const session = { tenantId, walletAddress: wallet, subjectId: "subject" };
  const integration = createEarlyMatchIntegration({
    store,
    now: () => Date.parse("2026-10-17T20:00:00.000Z"),
    origin: "https://manage.unetworknodes.io",
    requireTenantSession: async id => {
      state.sessionReads += 1;
      if (id !== tenantId || state.session === "missing") throw Object.assign(new Error("PROVIDER_SESSION_UNAVAILABLE"), { code: "PROVIDER_SESSION_UNAVAILABLE", status: 503 });
      return session;
    },
    read: async (_session, source, pagination, extra) => {
      state.reads.push({ source, pagination, extra });
      if (source === "licenses.list" && extra?.licenseId) return state.exact;
      if (source === "licenses.list") {
        const offset = pagination?.offset ?? 0;
        return state.inventory.slice(offset, offset + (pagination?.pageSize ?? 1000));
      }
      if (source === "lease.id-by-license") return state.lease;
      if (source === "messaging.massMessageRecipients") return state.audience;
      if (source === "messaging.conversations") return state.conversations ?? [];
      if (source === "messaging.eligibility") return state.eligibility?.(extra?.licenseId) ?? [];
      if (source === "licenses.ids") {
        if (state.identities === false) throw new Error("ids unavailable");
        if (Array.isArray(state.identities)) return state.identities;
        return state.inventory.map(row => ({ id: row.id, alias: row.alias ?? null, isBound: row.isBound !== false, isLeased: row.isLeased === true, attested: null }));
      }
      if (source === "rewards.allocations") return state.allocations(pagination?.offset ?? 0, extra?.licenseId);
      throw new Error(`unexpected ${source}`);
    },
  });
  return { integration, store };
}

async function tokenFor(integration) {
  const created = await integration.create(tenantId, "CCV early match");
  return created.token;
}

test("a complete single-license lease estimate is returned in ULO micros", async () => {
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [license(licenseId)],
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [{ licenseId, leaseId, uloUserId: ulo }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-1", licenseId }] } });
  assert.equal(response.status, 200);
  const result = response.body.results[0];
  assert.equal(result.state, "available");
  assert.deepEqual(result.reasonCodes, []);
  assert.equal(result.amount.valueMicros, "5500000");
  assert.equal(result.amount.perspective, "ulo");
  assert.equal(result.amount.evidenceBasis, EARLY_MATCH_EVIDENCE_BASIS);
  assert.equal(result.amount.completeness, "complete");
  assert.equal(result.amount.thresholdMet, true);
  assert.equal(result.amount.unoOwnerAllocationMicros, "4500000");
  assert.equal(result.split.unoShareBps, 4500);
  assert.equal(result.split.uloShareBps, 5500);
  assert.equal(result.assignment.licenseLeaseId, leaseId);
  assert.equal(result.assignment.claimantBinding, "bound");
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 1);
  assert.equal(result.license.matchMethod, "exact");
  assert.equal(result.license.ownershipCheck, "confirmed");
  assert.equal(result.source.observedAt, "2026-10-17T20:00:00.000Z");
  assert.equal(result.license.nodeHubUrl, `https://manage.unetworknodes.io/#/licenses?license=${licenseId}`);
  assert.equal(result.source.freshness, "observed");
  assert.equal(state.reads.some(read => read.source === "licenses.list" && read.pagination), false);
  assert.equal(JSON.stringify(response).includes(token), false);
});

test("earnings below 5 UP stay complete and unmet, and other leases do not count", async () => {
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [license(licenseId)],
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [],
    allocations: offset => offset === 0 ? [allocation("owner", 1_000_000), allocation("other-lease", 9_000_000, "license_owner", "lease-old"), allocation("operator", 9_000_000, "license_operator"), allocation("pending", 9_000_000, "license_owner", leaseId)] : [],
  };
  state.allocations = offset => offset === 0 ? [
    { ...allocation("owner", 1_000_000), completedAt: "2026-09-01T00:00:00.000Z" },
    allocation("other-lease", 9_000_000, "license_owner", "lease-old"),
    allocation("operator", 9_000_000, "license_operator"),
    { ...allocation("pending", 9_000_000), completedAt: null },
  ] : [];
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-low", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.state, "available");
  assert.equal(result.amount.valueMicros, estimateUloMicros(1_000_000, split).toString());
  assert.equal(result.amount.thresholdMet, false);
  assert.equal(result.amount.pendingExcluded, true);
  assert.equal(BigInt(result.amount.valueMicros) < 5_000_000n, true);
});

test("a second license held by the same ULO blocks a bound result", async () => {
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [license(licenseId), license(otherId)],
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [{ licenseId, leaseId, uloUserId: ulo }, { licenseId: otherId, leaseId: "lease-2", uloUserId: ulo }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-multi", visibleIdentifier: "0x7a...a8b1" }] } });
  const result = response.body.results[0];
  assert.equal(result.license.matchMethod, "prefix_suffix_unique");
  assert.equal(result.license.canonicalId, licenseId);
  assert.equal(result.operatorLicenses.count, 2);
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.assignment.claimantBinding, "multiple");
  assert.equal(result.state, "incomplete");
  assert.ok(result.reasonCodes.includes("MULTIPLE_ULO_LICENSES"));
  assert.equal(result.amount.valueMicros, "5500000");
});

test("an unfinished inventory does not invent a single-license count", async () => {
  const many = Array.from({ length: 20000 }, (_, index) => license(`0x${index.toString(16).padStart(64, "a")}`, `other-${index}`));
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: many,
    identities: false,
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [{ licenseId, leaseId, uloUserId: ulo }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-open", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "undetermined");
  assert.equal(result.assignment.claimantBinding, "unresolved");
  assert.equal(result.state, "incomplete");
  assert.ok(result.reasonCodes.includes("ULO_LICENSE_COUNT_UNDETERMINED"));
});

test("two audience rows flag multiple licenses when the wallet walk cannot finish", async () => {
  const many = Array.from({ length: 20000 }, (_, index) => license(`0x${index.toString(16).padStart(64, "b")}`, `other-${index}`));
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: many,
    identities: false,
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [{ licenseId, leaseId, uloUserId: ulo }, { licenseId: otherId, leaseId: "lease-2", uloUserId: ulo }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-audience", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "at_least");
  assert.equal(result.operatorLicenses.count, 2);
  assert.equal(result.assignment.claimantBinding, "multiple");
  assert.ok(result.reasonCodes.includes("MULTIPLE_ULO_LICENSES"));
});

test("rows that omit the lease id keep the earnings incomplete", async () => {
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [license(licenseId)],
    exact: [license(licenseId)],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" },
    audience: [],
    allocations: offset => offset === 0 ? [{ ...allocation("bare", 4_500_000), licenseLeaseId: null }] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-bare", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.amount.valueMicros, undefined);
  assert.equal(result.amount.completeness, "incomplete");
  assert.ok(result.reasonCodes.includes("ALLOCATION_LEASE_UNSCOPED"));
});

test("a license row without a lease id uses the owner lease lookup", async () => {
  const listed = license(licenseId, ulo, { leaseId: null });
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [listed, license(otherId, "someone-else")],
    exact: [listed],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: leaseId },
    audience: [{ licenseId, leaseId, uloUserId: ulo }, { licenseId: otherId, leaseId: "lease-2", uloUserId: "someone-else" }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-code", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.assignment.licenseLeaseId, leaseId);
  assert.equal(result.amount.valueMicros, "5500000");
  assert.equal(result.amount.thresholdMet, true);
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 1);
  assert.equal(result.state, "available");
});

test("refresh pages at the provider cap and verify serves the snapshot", async () => {
  const thirdId = "0x" + "c".repeat(64);
  const inventory = [license(licenseId), license(otherId, "someone-else"), license(thirdId, ulo)];
  const pageSizes = [];
  const pagedReads = [];
  let clock = Date.parse("2026-10-17T20:00:00.000Z");
  let failNextList = true;
  const integration = createEarlyMatchIntegration({
    store: createMemoryIntegrationTokenStore(),
    inventoryStore: createMemoryEarlyMatchInventoryStore(),
    now: () => clock,
    origin: "https://manage.unetworknodes.io",
    requireTenantSession: async () => ({ tenantId, walletAddress: wallet, subjectId: "subject" }),
    read: async (_session, source, pagination, extra) => {
      if (source === "licenses.list" && extra?.licenseId) return [license(licenseId)];
      if (source === "licenses.list") {
        pageSizes.push(pagination?.pageSize);
        pagedReads.push(pagination?.offset ?? 0);
        if (failNextList) {
          failNextList = false;
          throw Object.assign(new Error("PROVIDER_HTTP_400"), { code: "PROVIDER_HTTP_400", status: 400 });
        }
        const offset = pagination?.offset ?? 0;
        return inventory.slice(offset, offset + (pagination?.pageSize ?? 100));
      }
      if (source === "licenses.ids") return inventory.map(row => ({ id: row.id, alias: null, isBound: true, isLeased: true, attested: null }));
      if (source === "lease.id-by-license") return { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: "code" };
      if (source === "messaging.massMessageRecipients") return [
        { licenseId, leaseId, uloUserId: ulo },
        { licenseId: otherId, leaseId: "lease-2", uloUserId: "someone-else" },
        { licenseId: thirdId, leaseId: "lease-3", uloUserId: ulo },
      ];
      if (source === "rewards.allocations") return (pagination?.offset ?? 0) === 0 ? [allocation("a1", 4_500_000)] : [];
      throw new Error(`unexpected ${source}`);
    },
  });
  const token = await tokenFor(integration);
  const stalled = await integration.scheduledRefresh();
  assert.equal(stalled[0].state, "partial");
  assert.deepEqual(pageSizes, [100]);
  const refreshed = await integration.scheduledRefresh();
  assert.equal(refreshed[0].state, "complete");
  assert.ok(pageSizes.every(size => size === 100));
  const pagesBeforeVerify = pagedReads.length;
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-cache", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(pagedReads.length, pagesBeforeVerify);
  assert.equal(result.source.freshness, "observed");
  assert.equal(Object.hasOwn(result.source, "inventoryObservedAt"), false);
  assert.deepEqual(Object.keys(result.source).sort(), ["coverage", "earningsThroughAt", "freshness", "observedAt"]);
  assert.equal(result.license.inventoryCoverage, "complete");
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 2);
  assert.equal(result.amount.valueMicros, "5500000");
  clock += 46 * 60 * 1000;
  const stale = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-stale", licenseId }] } });
  assert.equal(stale.body.results[0].source.freshness, "observed");
  assert.equal(pagedReads.length, pagesBeforeVerify);
  assert.equal(stale.body.results[0].operatorLicenses.count, 2);
});

function identity(id, isLeased) {
  return { id, alias: null, isBound: true, isLeased, attested: null };
}

test("identity flags decide the current lease when list rows only have historical dates", async () => {
  const historicalId = "0x" + "d".repeat(64);
  const listed = license(licenseId, null, { leaseId: null, isLeased: undefined, leaseUserId: null });
  const historical = license(historicalId, null, { leaseId: null, isLeased: undefined, leaseUserId: null });
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [listed, historical],
    identities: [identity(licenseId, true), identity(historicalId, false)],
    exact: [listed],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: leaseId },
    audience: [
      { licenseId, leaseId, uloUserId: ulo },
      { licenseId: historicalId, leaseId: "lease-old", uloUserId: ulo },
    ],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-identity", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 1);
  assert.equal(result.assignment.claimantBinding, "bound");
  assert.equal(result.amount.valueMicros, "5500000");
  assert.equal(result.state, "available");
});

test("a leased identity without a list lessee uses the audience and still finishes the count", async () => {
  const secondId = "0x" + "e".repeat(64);
  const listed = license(licenseId, null, { leaseId: null, isLeased: undefined, leaseUserId: null });
  const second = license(secondId, null, { leaseId: null, isLeased: undefined, leaseUserId: null });
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [listed, second],
    identities: [identity(licenseId, true), identity(secondId, true)],
    exact: [listed],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: leaseId },
    audience: [
      { licenseId, leaseId, uloUserId: ulo },
      { licenseId: secondId, leaseId: "lease-2", uloUserId: ulo },
    ],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-audience-lessee", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 2);
  assert.equal(result.assignment.claimantBinding, "multiple");
  assert.ok(result.reasonCodes.includes("MULTIPLE_ULO_LICENSES"));
  assert.equal(result.amount.valueMicros, "5500000");
});

test("the license row lessee wins when the audience names someone else", async () => {
  const listed = license(licenseId, ulo, { isLeased: undefined, leaseId: null });
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [listed],
    identities: [identity(licenseId, true)],
    exact: [listed],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: leaseId },
    audience: [{ licenseId, leaseId: "lease-old", uloUserId: "someone-else" }],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-row-lessee", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 1);
  assert.equal(result.state, "available");
});

test("conflicting audience rows follow the current lease, then eligibility", async () => {
  const bareId = "0x" + "f".repeat(64);
  const listed = license(licenseId, null, { leaseUserId: null, leaseId: null, isLeased: undefined });
  const bare = license(bareId, null, { leaseUserId: null, leaseId: null, isLeased: undefined });
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [listed, bare],
    identities: [identity(licenseId, true), identity(bareId, true)],
    exact: [listed],
    lease: { sharePercentage: 45, startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-07-01T00:00:00.000Z", leaseCode: leaseId },
    audience: [
      { licenseId, leaseId: "lease-old", uloUserId: "someone-else" },
      { licenseId, leaseId, uloUserId: ulo },
    ],
    eligibility: id => id === bareId ? [{ isEligible: true, reason: "OK", activeLeaseId: "lease-bare", uloUserId: "someone-else", unoOptedIn: true, uloOptedIn: true }] : [],
    allocations: offset => offset === 0 ? [allocation("a1", 4_500_000)] : [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-resolve-lessee", licenseId }] } });
  const result = response.body.results[0];
  assert.equal(result.operatorLicenses.state, "determined");
  assert.equal(result.operatorLicenses.count, 1);
  assert.equal(result.assignment.claimantBinding, "bound");
  assert.equal(result.state, "available");
});

test("an unresolved visible identifier still returns every result block", async () => {
  const state = {
    session: "present",
    sessionReads: 0,
    reads: [],
    inventory: [license(licenseId)],
    exact: [],
    lease: null,
    audience: [],
    allocations: () => [],
  };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-partial", visibleIdentifier: "0x67\u20267b99" }] } });
  const result = response.body.results[0];
  assert.equal(result.state, "incomplete");
  assert.equal(result.reasonCode, "LICENSE_UNRESOLVED");
  assert.equal(result.license.matchMethod, "unresolved");
  assert.equal(result.assignment.licenseLeaseId, null);
  assert.equal(result.assignment.claimantBinding, "unresolved");
  assert.equal(result.split, null);
  assert.equal(result.amount.valueMicros, null);
  assert.equal(result.amount.completeness, "incomplete");
  assert.equal(result.operatorLicenses.state, "undetermined");
  assert.equal(result.source.freshness, "observed");
  assert.deepEqual(result.eligibleRewardCategories, ["license_owner"]);
});

test("a missing provider session is an explicit unavailable result and does not read rewards", async () => {
  const state = { session: "missing", sessionReads: 0, reads: [], inventory: [], exact: [], lease: null, audience: [], allocations: () => [] };
  const { integration } = harness(state);
  const token = await tokenFor(integration);
  const response = await integration.verify({ authorization: `Bearer ${token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "claim-off", licenseId }] } });
  assert.equal(response.status, 200);
  assert.equal(response.body.results[0].state, "unavailable");
  assert.equal(response.body.results[0].reasonCode, "PROVIDER_SESSION_UNAVAILABLE");
  assert.equal(state.reads.length, 0);
});

test("integration tokens are hashed, shown once, revoked, and rate limited", async () => {
  const db = createSqliteD1();
  const migration = readMigrations().find(file => file.name === "0038_integration_tokens.sql");
  db.exec(migration.sql);
  const store = createD1IntegrationTokenStore({ db });
  let clock = Date.parse("2026-10-17T20:00:00.000Z");
  const integration = createEarlyMatchIntegration({
    store,
    now: () => clock,
    requireTenantSession: async () => { throw Object.assign(new Error("x"), { status: 503 }); },
    read: async () => [],
  });
  const created = await integration.create(tenantId, "CCV early match");
  assert.match(created.token, /^nhi_[A-Za-z0-9_-]{43}$/);
  assert.equal(created.token.startsWith(created.prefix), true);
  const listed = await integration.list(tenantId);
  assert.equal(listed.length, 1);
  assert.equal(JSON.stringify(listed).includes(created.token), false);
  const stored = await store.findByHash(hashIntegrationToken(created.token));
  assert.equal(stored.tokenHash, hashIntegrationToken(created.token));
  assert.equal(stored.token, undefined);
  await assert.rejects(() => integration.verify({ authorization: "Bearer not-a-token", body: { version: 2, accountId: tenantId, claims: [{ claimId: "c", licenseId }] } }), { code: "INTEGRATION_TOKEN_INVALID", status: 401 });
  await assert.rejects(() => integration.verify({ authorization: `Bearer ${created.token}`, body: { version: 2, accountId: "acct_" + "b".repeat(32), claims: [{ claimId: "c", licenseId }] } }), { code: "INTEGRATION_ACCOUNT_MISMATCH", status: 403 });
  for (let attempt = 0; attempt < 30; attempt += 1) await integration.verify({ authorization: `Bearer ${created.token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: `c${attempt}`, licenseId }] } });
  await assert.rejects(() => integration.verify({ authorization: `Bearer ${created.token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "overflow", licenseId }] } }), { code: "INTEGRATION_RATE_LIMITED", status: 429 });
  clock += 61_000;
  assert.deepEqual(await store.listActiveTenantIds(), [tenantId]);
  await integration.revoke(tenantId, created.id);
  assert.deepEqual(await store.listActiveTenantIds(), []);
  await assert.rejects(() => integration.verify({ authorization: `Bearer ${created.token}`, body: { version: 2, accountId: tenantId, claims: [{ claimId: "revoked", licenseId }] } }), { code: "INTEGRATION_TOKEN_INVALID", status: 401 });
});

test("the inventory snapshot round-trips through D1 and drops the previous generation", async () => {
  const db = createSqliteD1();
  const migration = readMigrations().find(file => file.name === "0039_early_match_inventory.sql");
  db.exec(migration.sql);
  const store = createD1EarlyMatchInventoryStore({ db });
  const started = await store.beginBuild(tenantId, 1_700_000_000_000);
  assert.equal(started.generation, 1);
  assert.equal(started.offset, 0);
  await store.appendLicenses(tenantId, started.generation, [license(licenseId)]);
  await store.markProgress(tenantId, started.generation, 100);
  await store.finishBuild(tenantId, started.generation, {
    observedAt: 1_700_000_000_000,
    licenses: [license(licenseId, ulo, { isLeased: true })],
    audience: [{ licenseId, leaseId, uloUserId: ulo }],
  });
  const candidates = await store.readPublishedPassCandidates(tenantId);
  assert.equal(candidates.generation, 1);
  assert.deepEqual(candidates.licenseIds, []);
  const published = await store.readPublished(tenantId);
  assert.equal(published.generation, 1);
  assert.equal(published.licenses.length, 1);
  assert.equal(published.licenses[0].leaseUserId, ulo);
  assert.equal(published.identities[0].isLeased, true);
  assert.equal(published.audience[0].uloUserId, ulo);
  const next = await store.beginBuild(tenantId, 1_700_000_100_000);
  assert.equal(next.generation, 2);
  await store.finishBuild(tenantId, next.generation, {
    observedAt: 1_700_000_100_000,
    licenses: [license(otherId, "someone-else")],
    audience: [],
  });
  const replaced = await store.readPublished(tenantId);
  assert.equal(replaced.generation, 2);
  assert.equal(replaced.licenses[0].id, otherId);
  const leftover = await db.prepare("SELECT COUNT(*) AS n FROM early_match_license_rows WHERE generation = 1").first();
  assert.equal(leftover.n, 0);
  assert.deepEqual((await store.readPublishedPassCandidates(tenantId)).licenseIds, []);
});

test("published pass candidates are the unleased rows of the latest generation", async () => {
  const freeId = "0x1111111111111111111111111111111111111111111111111111111111111111";
  const memory = createMemoryEarlyMatchInventoryStore();
  const db = createSqliteD1();
  db.exec(readMigrations().find(file => file.name === "0039_early_match_inventory.sql").sql);
  const durable = createD1EarlyMatchInventoryStore({ db });
  for (const store of [memory, durable]) {
    assert.equal(await store.readPublishedPassCandidates(tenantId), null);
    assert.equal(await store.readPublishedPassGeneration(tenantId), null);
    await store.beginBuild(tenantId, 1_700_000_000_000);
    await store.finishBuild(tenantId, 1, {
      observedAt: 1_700_000_000_000,
      licenses: [
        license(licenseId),
        { id: freeId, isLeased: false, leaseUserId: null },
        { id: otherId, isLeased: false, leaseUserId: "still-assigned" },
      ],
      audience: [],
    });
    const candidates = await store.readPublishedPassCandidates(tenantId);
    assert.equal(candidates.generation, 1);
    assert.equal(await store.readPublishedPassGeneration(tenantId), 1);
    assert.deepEqual(candidates.licenseIds, [freeId]);
  }
  db.close();
});

async function totalChanges(db) {
  return Number((await db.prepare("SELECT total_changes() AS n").bind().first()).n);
}

test("a D1 finish writes only the license and audience rows that changed", async () => {
  const thirdId = "0x" + "d".repeat(64);
  const db = createSqliteD1();
  db.exec(readMigrations().find(file => file.name === "0039_early_match_inventory.sql").sql);
  const store = createD1EarlyMatchInventoryStore({ db });
  const build = await store.beginBuild(tenantId, 1_700_000_000_000);
  const licenses = [license(licenseId), license(otherId, "someone-else"), license(thirdId, ulo, { leaseId: "lease-3" })];
  const audience = [
    { licenseId, leaseId, uloUserId: ulo },
    { licenseId: otherId, leaseId: "lease-2", uloUserId: "someone-else" },
  ];
  await store.finishBuild(tenantId, build.generation, { observedAt: 1_700_000_000_000, licenses, audience });

  // The same snapshot again: only the snapshot pointer row is touched.
  let before = await totalChanges(db);
  await store.finishBuild(tenantId, build.generation, { observedAt: 1_700_000_100_000, licenses, audience });
  assert.equal(await totalChanges(db) - before, 1);

  // One license loses its lessee, one license and one audience row go away, and
  // one audience row changes user: four row writes plus the pointer.
  before = await totalChanges(db);
  await store.finishBuild(tenantId, build.generation, {
    observedAt: 1_700_000_200_000,
    licenses: [license(licenseId), license(otherId, null, { isLeased: false, leaseId: null })],
    audience: [{ licenseId, leaseId, uloUserId: "ulo-operator-2" }],
  });
  assert.equal(await totalChanges(db) - before, 5);
  const published = await store.readPublished(tenantId);
  assert.equal(published.generation, build.generation);
  assert.equal(published.observedAt, 1_700_000_200_000);
  assert.deepEqual(published.licenses.map(row => row.id).sort(), [licenseId, otherId].sort());
  const other = published.licenses.find(row => row.id === otherId);
  assert.equal(other.leaseUserId, null, "a changed row is replaced, not merged");
  assert.equal(other.leaseId, null);
  assert.equal(other.isLeased, false);
  assert.deepEqual(published.audience, [{ licenseId, leaseId, uloUserId: "ulo-operator-2" }]);
  assert.deepEqual((await store.readPublishedPassCandidates(tenantId)).licenseIds, [otherId]);
});

test("a refresh with a published snapshot updates it in place instead of staging a new generation", async () => {
  const db = createSqliteD1();
  db.exec(readMigrations().find(file => file.name === "0039_early_match_inventory.sql").sql);
  const inventoryStore = createD1EarlyMatchInventoryStore({ db });
  const thirdId = "0x" + "e".repeat(64);
  const state = {
    inventory: [license(licenseId), license(otherId, "someone-else"), license(thirdId, null, { isLeased: false, leaseId: null })],
    identitiesFail: false,
  };
  let clock = Date.parse("2026-10-17T20:00:00.000Z");
  const integration = createEarlyMatchIntegration({
    store: createMemoryIntegrationTokenStore(),
    inventoryStore,
    now: () => clock,
    origin: "https://manage.unetworknodes.io",
    requireTenantSession: async () => ({ tenantId, walletAddress: wallet, subjectId: "subject" }),
    read: async (_session, source, pagination, extra) => {
      if (source === "licenses.list" && extra?.licenseId) return state.inventory.filter(row => row.id === extra.licenseId);
      if (source === "licenses.list") {
        const offset = pagination?.offset ?? 0;
        return state.inventory.slice(offset, offset + (pagination?.pageSize ?? 100));
      }
      if (source === "licenses.ids") {
        if (state.identitiesFail) throw new Error("ids unavailable");
        return state.inventory.map(row => identity(row.id, row.isLeased === true));
      }
      if (source === "messaging.massMessageRecipients") return state.inventory
        .filter(row => row.leaseUserId)
        .map(row => ({ licenseId: row.id, leaseId: row.leaseId, uloUserId: row.leaseUserId }));
      if (source === "lease.id-by-license") return null;
      if (source === "messaging.conversations") return [];
      if (source === "messaging.eligibility") return [];
      throw new Error(`unexpected ${source}`);
    },
  });
  await tokenFor(integration);

  const first = await integration.scheduledRefresh();
  assert.equal(first[0].state, "complete");
  assert.equal(await inventoryStore.readPublishedPassGeneration(tenantId), 1);

  // Past the freshness window with nothing changed: no new generation and no
  // license or audience writes, only the published-at pointer.
  clock += 46 * 60 * 1000;
  let before = await totalChanges(db);
  const unchanged = await integration.scheduledRefresh();
  assert.equal(unchanged[0].state, "complete");
  assert.equal(await totalChanges(db) - before, 1);
  assert.equal(await inventoryStore.readPublishedPassGeneration(tenantId), 1);
  assert.equal((await inventoryStore.progress(tenantId)).publishedAt, clock);

  // A license becomes leased: the published generation picks it up in place.
  state.inventory[2] = license(thirdId, "new-operator", { leaseId: "lease-3" });
  clock += 46 * 60 * 1000;
  before = await totalChanges(db);
  const changed = await integration.scheduledRefresh();
  assert.equal(changed[0].state, "complete");
  assert.equal(await totalChanges(db) - before, 3, "one license row, one audience row, and the pointer");
  assert.equal(await inventoryStore.readPublishedPassGeneration(tenantId), 1);
  assert.deepEqual((await inventoryStore.readPublishedPassCandidates(tenantId)).licenseIds, []);
  const leftover = await db.prepare("SELECT COUNT(*) AS n FROM early_match_license_rows WHERE generation <> 1").bind().first();
  assert.equal(leftover.n, 0);

  // When the identity read fails, the walk is staged in a new generation and
  // the published snapshot stays as it was, exactly as before.
  state.identitiesFail = true;
  clock += 46 * 60 * 1000;
  const failed = await integration.scheduledRefresh();
  assert.equal(failed[0].state, "partial");
  const progress = await inventoryStore.progress(tenantId);
  assert.equal(progress.publishedGeneration, 1);
  assert.equal(progress.buildingGeneration, 2);
  state.identitiesFail = false;
  const resumed = await integration.scheduledRefresh();
  assert.equal(resumed[0].state, "complete");
  assert.equal(await inventoryStore.readPublishedPassGeneration(tenantId), 2);
  const stale = await db.prepare("SELECT COUNT(*) AS n FROM early_match_license_rows WHERE generation = 1").bind().first();
  assert.equal(stale.n, 0);
});
