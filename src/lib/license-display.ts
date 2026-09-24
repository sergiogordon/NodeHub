import { useCallback, useEffect, useState } from "react";

const MASK_STORAGE_PREFIX = "nodehub:license-ids-masked:v1:";
const DEFAULT_MASKED = false;

function storage() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function storageKey(identity: string) {
  return `${MASK_STORAGE_PREFIX}${identity.toLocaleLowerCase()}`;
}

function parseStored(value: string | null) {
  return value === "1" ? true : value === "0" ? false : DEFAULT_MASKED;
}

export function readLicenseIdsMasked(identity: string) {
  return parseStored(storage()?.getItem(storageKey(identity)) ?? null);
}

export function writeLicenseIdsMasked(identity: string, masked: boolean) {
  try {
    storage()?.setItem(storageKey(identity), masked ? "1" : "0");
  } catch {
    // Display preferences are best-effort when browser storage is disabled.
  }
}

export function useLicenseIdsMasked(identity: string) {
  const [masked, setMasked] = useState(() => readLicenseIdsMasked(identity));

  useEffect(() => {
    setMasked(readLicenseIdsMasked(identity));
  }, [identity]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey(identity)) return;
      setMasked(parseStored(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [identity]);

  const update = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    setMasked(current => {
      const value = typeof next === "function" ? next(current) : next;
      writeLicenseIdsMasked(identity, value);
      return value;
    });
  }, [identity]);

  return { masked, setMasked: update };
}

export function maskIdentifier(value: string | null | undefined, masked: boolean, head = 8, tail = 6) {
  if (!value) return "—";
  if (!masked || value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function abbreviateLicenseIdentifier(value: string | null | undefined) {
  if (!value) return "—";
  return value.length > 8 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

export function licenseDisplayName(alias: string | null | undefined, id: string | null | undefined) {
  return alias?.trim() || abbreviateLicenseIdentifier(id);
}

export function formatRelativeTime(value: string | null | undefined, now = Date.now()) {
  if (!value) return "—";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const delta = timestamp - now;
  const seconds = Math.round(Math.abs(delta) / 1000);
  if (seconds < 45) return delta >= 0 ? "in a moment" : "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return delta >= 0 ? `in ${minutes}m` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return delta >= 0 ? `in ${hours}h` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  return delta >= 0 ? `in ${days}d` : `${days}d ago`;
}
