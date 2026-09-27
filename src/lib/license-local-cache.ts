import type { FleetPerformanceScan, LicenseInventorySnapshot } from "./bff-client";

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
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
    const stored = snapshot as Record<string, unknown>;
    const coverage = stored.coverage;
    if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return null;
    const storedCoverage = coverage as Record<string, unknown>;
    if (storedCoverage.state !== "complete" || storedCoverage.indexing !== undefined) return null;
    if (!Array.isArray(stored.licenses) || stored.licenses.length === 0) return null;
    if (stored.delivery !== undefined && stored.delivery !== "full") return null;
    return { data: record.data as LicenseInventorySnapshot, partial: record.partial, missing: record.missing as string[] };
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
