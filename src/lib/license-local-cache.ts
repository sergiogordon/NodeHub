import type { FleetPerformanceScan, LicenseInventorySnapshot, LicenseRecord } from "./bff-client";

const DB_NAME = "nodehub-license-cache";
const DB_VERSION = 2;
const FLEET_SCAN_CACHE_TTL_MS = 2 * 60 * 1000;

function openCache(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("catalog")) db.createObjectStore("catalog");
      if (!db.objectStoreNames.contains("scan")) db.createObjectStore("scan");
      if (!db.objectStoreNames.contains("license-days")) db.createObjectStore("license-days");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

export type CachedLicenseDay = { date: string; licenseCount: number };

function readStore<T>(store: "catalog" | "scan" | "license-days", identity: string): Promise<T | null> {
  return openCache().then(db => {
    if (!db || !identity || identity === "signed-out" || identity === "anonymous") return null;
    return new Promise<T | null>(resolve => {
      const transaction = db.transaction(store, "readonly");
      const request = transaction.objectStore(store).get(identity);
      request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
      request.onerror = () => resolve(null);
    });
  }).catch(() => null);
}

function writeStore(store: "catalog" | "scan" | "license-days", identity: string, value: unknown) {
  if (!identity || identity === "signed-out" || identity === "anonymous") return;
  void openCache().then(db => {
    if (!db) return;
    const transaction = db.transaction(store, "readwrite");
    transaction.objectStore(store).put(value, identity);
  }).catch(() => {});
}

function optionalString(value: unknown) {
  return value === undefined || value === null || typeof value === "string";
}

function optionalBoolean(value: unknown) {
  return value === undefined || value === null || typeof value === "boolean";
}

function optionalFiniteNumber(value: unknown) {
  return value === undefined || value === null || typeof value === "number" && Number.isFinite(value);
}

function safeNonNegativeInteger(value: unknown) {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function validTimestamp(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validCachedLicenseRecord(value: unknown): value is LicenseRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || row.id.length === 0) return false;
  if (!optionalString(row.alias) || !optionalBoolean(row.isBound) || !optionalBoolean(row.isLeased) || !optionalBoolean(row.flagged) || !optionalBoolean(row.attested) || !optionalString(row.nodeId) || !optionalString(row.deviceName) || !optionalBoolean(row.isOnline) || !optionalFiniteNumber(row.uptime) || !optionalFiniteNumber(row.chainId) || !optionalBoolean(row.inTransit) || !optionalString(row.activationStartAt) || !optionalString(row.activationEndAt) || !optionalString(row.leaseFrom) || !optionalString(row.leaseTo) || !optionalString(row.validationLastSuccessAt) || !optionalString(row.attestationTier) || !optionalString(row.flagReason)) return false;
  if (row.sourcePage !== undefined && (!Number.isSafeInteger(row.sourcePage) || (row.sourcePage as number) < 1)) return false;
  if (row.distribution !== undefined && row.distribution !== null) {
    if (typeof row.distribution !== "object" || Array.isArray(row.distribution)) return false;
    const distribution = row.distribution as Record<string, unknown>;
    if (typeof distribution.unoPercentage !== "number" || !Number.isFinite(distribution.unoPercentage) || distribution.unoPercentage < 0 || distribution.unoPercentage > 100 || typeof distribution.uloPercentage !== "number" || !Number.isFinite(distribution.uloPercentage) || distribution.uloPercentage < 0 || distribution.uloPercentage > 100 || (distribution.source !== "active-lease" && distribution.source !== "license-default")) return false;
  }
  return true;
}

function validCachedLicenseSnapshot(value: unknown): value is LicenseInventorySnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.source !== "upstream" && snapshot.source !== "synthetic-fixture") return false;
  if (!Array.isArray(snapshot.licenses) || snapshot.licenses.length === 0 || !snapshot.licenses.every(validCachedLicenseRecord)) return false;
  if (snapshot.summary !== null) {
    if (!snapshot.summary || typeof snapshot.summary !== "object" || Array.isArray(snapshot.summary)) return false;
    const summary = snapshot.summary as Record<string, unknown>;
    if (!["totalLicensesCount", "activeLicensesCount", "leasedLicensesCount", "boundLicensesCount", "recentlyValidLicensesCount"].every(key => safeNonNegativeInteger(summary[key]))) return false;
  }
  if (!Array.isArray(snapshot.groups) || snapshot.groups.some(group => {
    if (!group || typeof group !== "object" || Array.isArray(group)) return true;
    const row = group as Record<string, unknown>;
    return typeof row.id !== "string" || typeof row.name !== "string" || !safeNonNegativeInteger(row.licenseCount);
  })) return false;
  if (snapshot.groupsError !== undefined && snapshot.groupsError !== null && (typeof snapshot.groupsError !== "string" || !/^[A-Z0-9_]{1,96}$/.test(snapshot.groupsError))) return false;
  if (snapshot.activationCredits !== null && !safeNonNegativeInteger(snapshot.activationCredits)) return false;
  if (!safeNonNegativeInteger(snapshot.providerTotal) || !validTimestamp(snapshot.indexedAt) || !validTimestamp(snapshot.fetchedAt)) return false;
  if (!snapshot.coverage || typeof snapshot.coverage !== "object" || Array.isArray(snapshot.coverage)) return false;
  const coverage = snapshot.coverage as Record<string, unknown>;
  if (coverage.state !== "complete" || coverage.indexing !== undefined || !safeNonNegativeInteger(coverage.indexedCount) || !safeNonNegativeInteger(coverage.providerTotal) || !validTimestamp(coverage.indexedAt) || coverage.providerTotal !== coverage.indexedCount || snapshot.providerTotal !== coverage.providerTotal || snapshot.indexedAt !== coverage.indexedAt) return false;
  if (coverage.metadataComplete !== undefined && typeof coverage.metadataComplete !== "boolean") return false;
  if (coverage.detailsComplete !== undefined && typeof coverage.detailsComplete !== "boolean") return false;
  if (!snapshot.counts || typeof snapshot.counts !== "object" || Array.isArray(snapshot.counts)) return false;
  const counts = snapshot.counts as Record<string, unknown>;
  if (!["all", "reporting", "leased", "bound", "flagged", "transit"].every(key => safeNonNegativeInteger(counts[key]))) return false;
  const expectedCounts = snapshot.licenses.reduce((result, row) => {
    result.all += 1;
    if (row.isOnline === true || row.validationLastSuccessAt != null) result.reporting += 1;
    if (row.isLeased === true) result.leased += 1;
    if (row.isBound === true) result.bound += 1;
    if (row.flagged === true) result.flagged += 1;
    if (row.inTransit === true) result.transit += 1;
    return result;
  }, { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 });
  return snapshot.licenses.length === coverage.indexedCount
    && ["all", "reporting", "leased", "bound", "flagged", "transit"].every(key => counts[key] === expectedCounts[key as keyof typeof expectedCounts]);
}

export function readLicenseCatalogCache(identity: string) {
  return readStore<unknown>("catalog", identity).then(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.partial !== "boolean" || !Array.isArray(record.missing) || !record.missing.every(item => typeof item === "string")) return null;
    // Only a snapshot this cache would have written counts as a hit. The read
    // path dereferences `coverage.state`, `licenses` and `delivery` as it paints,
    // so a partial or foreign body has to fall through to a server read instead
    // of reaching that code as a malformed snapshot.
    const snapshot = record.data;
    if (!validCachedLicenseSnapshot(snapshot) || (snapshot.delivery !== undefined && snapshot.delivery !== "full")) return null;
    return { data: snapshot, partial: record.partial, missing: record.missing as string[] };
  });
}

export function writeLicenseCatalogCache(identity: string, snapshot: LicenseInventorySnapshot, status: { partial?: boolean; missing?: readonly string[] } = {}) {
  if (snapshot.delivery === "prefix" || snapshot.delivery === "unchanged" || snapshot.licenses.length === 0) return;
  writeStore("catalog", identity, {
    data: snapshot,
    partial: status.partial === true,
    missing: [...new Set((status.missing ?? []).filter((item): item is string => typeof item === "string"))],
  });
}

export function readFleetScanCache(identity: string, now = Date.now()) {
  return readStore<unknown>("scan", identity).then(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (!record.data || typeof record.data !== "object" || Array.isArray(record.data) || !Number.isSafeInteger(record.storedAt) || (record.storedAt as number) < 0 || now < (record.storedAt as number) || now - (record.storedAt as number) > FLEET_SCAN_CACHE_TTL_MS) return null;
    return record.data as FleetPerformanceScan;
  });
}

export function writeFleetScanCache(identity: string, scan: FleetPerformanceScan) {
  writeStore("scan", identity, { data: scan, storedAt: Date.now() });
}

export function readLicenseDayCache(identity: string) {
  return readStore<CachedLicenseDay[]>("license-days", identity);
}

/** Keeps every closed day already stored and replaces a date when a newer count arrives. */
export async function writeLicenseDayCache(identity: string, days: readonly CachedLicenseDay[]) {
  if (!identity || identity === "signed-out" || identity === "anonymous" || days.length === 0) return;
  const existing = await readLicenseDayCache(identity);
  const merged = new Map((existing ?? []).map(day => [day.date, day.licenseCount]));
  for (const day of days) merged.set(day.date, day.licenseCount);
  writeStore("license-days", identity, [...merged.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, licenseCount]) => ({ date, licenseCount })));
}
