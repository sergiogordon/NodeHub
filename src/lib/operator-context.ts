import { useCallback, useEffect, useState } from "react";

export const OPERATOR_WINDOWS = ["24h", "7d", "30d", "all"] as const;
export type OperatorWindow = typeof OPERATOR_WINDOWS[number];

export const OPERATOR_STATUSES = ["all", "reporting", "leased", "bound", "flagged", "transit"] as const;
export type OperatorStatus = typeof OPERATOR_STATUSES[number];

export type OperatorContext = {
  window: OperatorWindow;
  licenseId: string | null;
  status: OperatorStatus;
};

export type OperatorContextPatch = Partial<OperatorContext>;

export const DEFAULT_OPERATOR_CONTEXT: OperatorContext = Object.freeze({
  window: "30d",
  licenseId: null,
  status: "all",
});

const CONTEXT_KEYS = new Set(["window", "license", "status"]);
const LICENSE_ID_PATTERN = /^[a-zA-Z0-9:_./-]{1,240}$/;

function hashValue(hash?: string) {
  if (typeof hash === "string") return hash;
  return typeof window === "undefined" ? "" : window.location.hash;
}

function splitHash(hash: string) {
  const question = hash.indexOf("?");
  return question < 0
    ? { route: hash, query: "" }
    : { route: hash.slice(0, question), query: hash.slice(question + 1) };
}

function isWindow(value: string | null): value is OperatorWindow {
  return value != null && (OPERATOR_WINDOWS as readonly string[]).includes(value);
}

function isStatus(value: string | null): value is OperatorStatus {
  return value != null && (OPERATOR_STATUSES as readonly string[]).includes(value);
}

function isSafeLicenseId(value: string | null) {
  return value != null && LICENSE_ID_PATTERN.test(value);
}

export function isValidOperatorContextQuery(hash: string) {
  const { query } = splitHash(hash);
  if (!query) return true;
  const params = new URLSearchParams(query);
  for (const key of params.keys()) if (!CONTEXT_KEYS.has(key)) return false;
  for (const key of CONTEXT_KEYS) if (params.getAll(key).length > 1) return false;
  if (params.has("window") && !isWindow(params.get("window"))) return false;
  if (params.has("status") && !isStatus(params.get("status"))) return false;
  if (params.has("license") && !isSafeLicenseId(params.get("license"))) return false;
  return true;
}

export function parseOperatorContext(hash?: string): OperatorContext {
  const { query } = splitHash(hashValue(hash));
  const params = new URLSearchParams(query);
  const windowValue = params.get("window");
  const statusValue = params.get("status");
  const licenseId = params.get("license");
  return {
    window: isWindow(windowValue) ? windowValue : DEFAULT_OPERATOR_CONTEXT.window,
    status: isStatus(statusValue) ? statusValue : DEFAULT_OPERATOR_CONTEXT.status,
    licenseId: isSafeLicenseId(licenseId) ? licenseId : null,
  };
}

function routeForHash(hash: string) {
  const { route } = splitHash(hash);
  return route.startsWith("#/") ? route : "#/overview";
}

export function buildOperatorHash(route: string, context: OperatorContext) {
  const safeRoute = route.startsWith("#/") ? route.split("?")[0] : "#/overview";
  const params = new URLSearchParams();
  if (context.window !== DEFAULT_OPERATOR_CONTEXT.window) params.set("window", context.window);
  if (context.licenseId && isSafeLicenseId(context.licenseId)) params.set("license", context.licenseId);
  if (context.status !== DEFAULT_OPERATOR_CONTEXT.status) params.set("status", context.status);
  const query = params.toString();
  return safeRoute + (query ? `?${query}` : "");
}

export function operatorContextHref(href: string, patch: OperatorContextPatch = {}) {
  if (!href.startsWith("#/")) return href;
  const { route, query } = splitHash(href);
  const current = parseOperatorContext();
  const target = query ? parseOperatorContext(`${route}?${query}`) : current;
  const next: OperatorContext = {
    window: patch.window ?? (query ? target.window : current.window),
    licenseId: patch.licenseId !== undefined ? patch.licenseId : query ? target.licenseId : current.licenseId,
    status: patch.status ?? (query ? target.status : current.status),
  };
  return buildOperatorHash(route, next);
}

export function operatorWindowToEarningsRange(value: OperatorWindow): "1D" | "7D" | "30D" | "All" {
  if (value === "24h") return "1D";
  if (value === "7d") return "7D";
  if (value === "all") return "All";
  return "30D";
}

export function earningsRangeToOperatorWindow(value: string): OperatorWindow | null {
  if (value === "1D") return "24h";
  if (value === "7D") return "7d";
  if (value === "30D") return "30d";
  if (value === "All") return "all";
  return null;
}

export function operatorWindowToLicenseRewardWindow(value: OperatorWindow): "24h" | "7d" | "30d" | "all" {
  return value;
}

export function licenseRewardWindowToOperatorWindow(value: string): OperatorWindow | null {
  return OPERATOR_WINDOWS.includes(value as OperatorWindow) ? value as OperatorWindow : null;
}

export function updateOperatorContext(patch: OperatorContextPatch) {
  if (typeof window === "undefined") return;
  const current = parseOperatorContext();
  const next: OperatorContext = {
    window: patch.window ?? current.window,
    licenseId: patch.licenseId !== undefined ? patch.licenseId : current.licenseId,
    status: patch.status ?? current.status,
  };
  const nextHash = buildOperatorHash(routeForHash(window.location.hash), next);
  if (window.location.hash !== nextHash) window.location.hash = nextHash;
}

export function useOperatorContext() {
  const [context, setContext] = useState<OperatorContext>(() => parseOperatorContext());
  useEffect(() => {
    const sync = () => setContext(parseOperatorContext());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const update = useCallback((patch: OperatorContextPatch) => {
    updateOperatorContext(patch);
    setContext(parseOperatorContext());
  }, []);
  return { context, updateContext: update };
}
