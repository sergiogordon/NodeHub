import type { FleetPerformanceScan, LicenseInventorySnapshot } from "./bff-client";

const DB_NAME = "nodehub-license-cache";
const DB_VERSION = 1;

function openCache(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("catalog")) db.createObjectStore("catalog");
      if (!db.objectStoreNames.contains("scan")) db.createObjectStore("scan");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

function readStore<T>(store: "catalog" | "scan", identity: string): Promise<T | null> {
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

function writeStore(store: "catalog" | "scan", identity: string, value: unknown) {
  if (!identity || identity === "signed-out" || identity === "anonymous") return;
  void openCache().then(db => {
    if (!db) return;
    const transaction = db.transaction(store, "readwrite");
    transaction.objectStore(store).put(value, identity);
  }).catch(() => {});
}

export function readLicenseCatalogCache(identity: string) {
  return readStore<LicenseInventorySnapshot>("catalog", identity);
}

export function writeLicenseCatalogCache(identity: string, snapshot: LicenseInventorySnapshot) {
  if (snapshot.delivery === "prefix" || snapshot.delivery === "unchanged" || snapshot.licenses.length === 0) return;
  writeStore("catalog", identity, snapshot);
}

export function readFleetScanCache(identity: string) {
  return readStore<FleetPerformanceScan>("scan", identity);
}

export function writeFleetScanCache(identity: string, scan: FleetPerformanceScan) {
  writeStore("scan", identity, scan);
}
