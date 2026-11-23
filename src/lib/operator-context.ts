import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { navigateWorkspace, readWorkspaceHash, subscribeWorkspaceLocation, workspaceHref } from "./workspace-location.ts";

export const OPERATOR_WINDOWS = ["24h", "7d", "30d", "all"] as const;
export type OperatorWindow = typeof OPERATOR_WINDOWS[number];

export const OPERATOR_STATUSES = ["all", "reporting", "leased", "bound", "flagged", "transit"] as const;
export type OperatorStatus = typeof OPERATOR_STATUSES[number];

export const LICENSE_STATUS_FILTERS = ["reporting", "available", "unassigned", "leased", "bound", "flagged", "transit"] as const;
export type LicenseStatusFilter = typeof LICENSE_STATUS_FILTERS[number];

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
type ContextKey = "window" | "license" | "status";
const ROUTE_CONTEXT_KEYS: Record<string, readonly ContextKey[]> = {
  "#/overview": ["window"],
  "#/nodes": ["window", "license", "status"],
  "#/insights": ["window", "license"],
  "#/trends": ["window", "license"],
  "#/rewards": ["window", "license"],
  "#/messages": ["license"],
  "#/licenses": ["license"],
};
const EXPLICIT_CONTEXT_KEYS: Record<string, readonly ContextKey[]> = {
  "#/overview": ["window"],
  "#/nodes": ["window", "license", "status"],
  "#/insights": ["window", "license"],
  "#/trends": ["window", "license"],
  "#/rewards": ["window", "license"],
  "#/messages": ["license"],
  "#/licenses": ["license", "status"],
};
const LICENSE_ID_PATTERN = /^[a-zA-Z0-9:_./-]{1,240}$/;
const NODES_ROUTE = "#/nodes";
const LICENSES_ROUTE = "#/licenses";
const INSIGHTS_ROUTE = "#/insights";
const TASKS_ROUTE = "#/tasks";
const TRENDS_ROUTE = "#/trends";
const NODES_VIEW_KEYS = new Set(["q", "filter", "sort"]);
const INSIGHTS_VIEW_KEYS = new Set(["view", "period"]);
const TASKS_VIEW_KEYS = new Set(["q", "page", "range"]);
const TASKS_RANGE_VALUES = new Set(["1d", "7d", "30d", "all"]);
const TRENDS_VIEW_KEYS = new Set(["range"]);
const TRENDS_NINETY_DAY = "90d";
const INSIGHTS_VIEW_VALUES = new Set(["overview", "network", "reward-review"]);
const INSIGHTS_PERIOD_VALUES = new Set(["7D", "30D", "90D", "All"]);
const NODES_FILTER_VALUES = new Set(["all", "needs-review", "flagged", "zero-uptime", "earning", "bound", "leased", "unassigned"]);
const NODES_SORT_VALUES = new Set(["rewards-desc", "rewards24h-desc", "uptime-asc", "uptime-desc", "name-asc", "review-first"]);
const NODES_QUERY_MAX_LENGTH = 120;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

function hashValue(hash?: string) {
  if (typeof hash === "string") return hash;
  return readWorkspaceHash();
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

function parseLicenseStatusFilters(value: string | null): LicenseStatusFilter[] | null {
  if (value === null || value === "all") return [];
  const tokens = value.split(",");
  const filters = LICENSE_STATUS_FILTERS.filter(filter => tokens.includes(filter));
  return filters.length === tokens.length ? filters : null;
}

function readLicenseStatusKey(hash = readWorkspaceHash()) {
  const { route, query } = splitHash(hash);
  if (route !== LICENSES_ROUTE) return "";
  const params = new URLSearchParams(query);
  if (params.getAll("status").length !== 1) return "";
  return parseLicenseStatusFilters(params.get("status"))?.join(",") ?? "";
}

export function withLicenseStatusFilters(hash: string, filters: readonly LicenseStatusFilter[]) {
  const { route, query } = splitHash(hash);
  if (route !== LICENSES_ROUTE) return hash;
  const params = new URLSearchParams(query);
  const value = LICENSE_STATUS_FILTERS.filter(filter => filters.includes(filter)).join(",");
  if (value) params.set("status", value);
  else params.delete("status");
  return params.size ? `${route}?${params}` : route;
}

export function useLicenseStatusFilters() {
  const key = useSyncExternalStore(subscribeWorkspaceLocation, readLicenseStatusKey, () => "");
  const filters = useMemo(() => parseLicenseStatusFilters(key || null) ?? [], [key]);
  const update = (next: readonly LicenseStatusFilter[] | ((current: readonly LicenseStatusFilter[]) => readonly LicenseStatusFilter[])) => {
    const current = readWorkspaceHash();
    const selection = typeof next === "function" ? next(parseLicenseStatusFilters(readLicenseStatusKey(current) || null) ?? []) : next;
    const route = withLicenseStatusFilters(current, selection);
    if (route !== current) navigateWorkspace(route);
  };
  return { filters, update };
}

export function carryLicenseStatusFilters(href: string) {
  return withLicenseStatusFilters(href, parseLicenseStatusFilters(readLicenseStatusKey() || null) ?? []);
}

function isSafeLicenseId(value: string | null) {
  return value != null && LICENSE_ID_PATTERN.test(value);
}

export function isValidOperatorContextQuery(hash: string) {
  const { route, query } = splitHash(hash);
  if (!query) return true;
  const params = new URLSearchParams(query);
  // Tasks owns only its bounded local filter/page state. Ambient operator
  // context (window, license, status) is intentionally not accepted there so
  // a deep link cannot leak another workspace's scope into task allocations.
  const allowedKeys = route === NODES_ROUTE ? new Set([...CONTEXT_KEYS, ...NODES_VIEW_KEYS]) : route === INSIGHTS_ROUTE ? new Set([...CONTEXT_KEYS, ...INSIGHTS_VIEW_KEYS]) : route === TASKS_ROUTE ? TASKS_VIEW_KEYS : route === TRENDS_ROUTE ? new Set([...CONTEXT_KEYS, ...TRENDS_VIEW_KEYS]) : CONTEXT_KEYS;
  for (const key of params.keys()) if (!allowedKeys.has(key)) return false;
  for (const key of allowedKeys) if (params.getAll(key).length > 1) return false;
  if (params.has("window") && !isWindow(params.get("window"))) return false;
  if (params.has("status")) {
    const status = params.get("status");
    if (route === LICENSES_ROUTE ? parseLicenseStatusFilters(status) === null : !isStatus(status)) return false;
  }
  if (params.has("license") && !isSafeLicenseId(params.get("license"))) return false;
  if (route === INSIGHTS_ROUTE) {
    if (params.has("view") && !INSIGHTS_VIEW_VALUES.has(params.get("view") ?? "")) return false;
    if (params.has("period") && !INSIGHTS_PERIOD_VALUES.has(params.get("period") ?? "")) return false;
  }
  if (route === TASKS_ROUTE) {
    const search = params.get("q");
    if (search !== null && (CONTROL_CHARACTERS.test(search) || search.trim().length > NODES_QUERY_MAX_LENGTH)) return false;
    const page = params.get("page");
    if (page !== null && (!/^[1-9]\d{0,3}$/.test(page) || Number(page) > 5001)) return false;
    if (params.has("range") && !TASKS_RANGE_VALUES.has(params.get("range") ?? "")) return false;
  }
  if (route === TRENDS_ROUTE && params.has("range") && params.get("range") !== TRENDS_NINETY_DAY) return false;
  if (route === NODES_ROUTE) {
    const search = params.get("q");
    if (search !== null && (CONTROL_CHARACTERS.test(search) || search.trim().length > NODES_QUERY_MAX_LENGTH)) return false;
    if (params.has("filter") && !NODES_FILTER_VALUES.has(params.get("filter") ?? "")) return false;
    if (params.has("sort") && !NODES_SORT_VALUES.has(params.get("sort") ?? "")) return false;
  }
  return true;
}

function appendNodesViewQuery(hash: string, sourceQuery: string) {
  const source = new URLSearchParams(sourceQuery);
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const query = source.get("q");
  const filter = source.get("filter");
  const sort = source.get("sort");
  if (source.getAll("q").length === 1 && query && !CONTROL_CHARACTERS.test(query) && query.trim().length <= NODES_QUERY_MAX_LENGTH) params.set("q", query);
  if (source.getAll("filter").length === 1 && filter && NODES_FILTER_VALUES.has(filter) && filter !== "all") params.set("filter", filter);
  if (source.getAll("sort").length === 1 && sort && NODES_SORT_VALUES.has(sort) && sort !== "rewards-desc") params.set("sort", sort);
  const nextQuery = params.toString();
  return NODES_ROUTE + (nextQuery ? `?${nextQuery}` : "");
}

function appendInsightsViewQuery(hash: string, sourceQuery: string) {
  const source = new URLSearchParams(sourceQuery);
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const view = source.get("view");
  const period = source.get("period");
  if (source.getAll("view").length === 1 && view && INSIGHTS_VIEW_VALUES.has(view) && view !== "overview") params.set("view", view);
  if (source.getAll("period").length === 1 && period && INSIGHTS_PERIOD_VALUES.has(period) && period !== "7D") params.set("period", period);
  const nextQuery = params.toString();
  return INSIGHTS_ROUTE + (nextQuery ? `?${nextQuery}` : "");
}

function appendTasksViewQuery(hash: string, sourceQuery: string) {
  const source = new URLSearchParams(sourceQuery);
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const query = source.get("q");
  const page = source.get("page");
  if (source.getAll("q").length === 1 && query !== null && !CONTROL_CHARACTERS.test(query) && query.trim().length <= NODES_QUERY_MAX_LENGTH) {
    if (query.trim()) params.set("q", query.trim());
  }
  if (source.getAll("page").length === 1 && page !== null && /^[1-9]\d{0,3}$/.test(page) && Number(page) <= 5001 && page !== "1") params.set("page", page);
  const range = source.get("range");
  if (source.getAll("range").length === 1 && range && TASKS_RANGE_VALUES.has(range) && range !== "all") params.set("range", range);
  const nextQuery = params.toString();
  return TASKS_ROUTE + (nextQuery ? `?${nextQuery}` : "");
}

function appendTrendsViewQuery(hash: string, sourceQuery: string) {
  const source = new URLSearchParams(sourceQuery);
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  if (source.getAll("range").length === 1 && source.get("range") === TRENDS_NINETY_DAY) params.set("range", TRENDS_NINETY_DAY);
  const nextQuery = params.toString();
  return TRENDS_ROUTE + (nextQuery ? `?${nextQuery}` : "");
}

export function isTrendsNinetyDay(hash?: string) {
  const { route, query } = splitHash(hashValue(hash));
  if (route !== TRENDS_ROUTE || !query) return false;
  const params = new URLSearchParams(query);
  return params.getAll("range").length === 1 && params.get("range") === TRENDS_NINETY_DAY;
}

export function setTrendsNinetyDay() {
  if (typeof window === "undefined") return;
  const currentHash = readWorkspaceHash();
  if (splitHash(currentHash).route !== TRENDS_ROUTE) return;
  const current = parseOperatorContext(currentHash);
  const built = buildOperatorHash(TRENDS_ROUTE, { ...current, window: DEFAULT_OPERATOR_CONTEXT.window });
  const nextHash = appendTrendsViewQuery(built, `range=${TRENDS_NINETY_DAY}`);
  if (currentHash !== nextHash) navigateWorkspace(nextHash);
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

export function buildOperatorHash(route: string, context: OperatorContext, allowedOverride?: ReadonlySet<ContextKey>) {
  const safeRoute = route.startsWith("#/") ? route.split("?")[0] : "#/overview";
  const allowed = allowedOverride ?? new Set(ROUTE_CONTEXT_KEYS[safeRoute] ?? []);
  const params = new URLSearchParams();
  if (allowed.has("window") && context.window !== DEFAULT_OPERATOR_CONTEXT.window) params.set("window", context.window);
  if (allowed.has("license") && context.licenseId && isSafeLicenseId(context.licenseId)) params.set("license", context.licenseId);
  if (allowed.has("status") && context.status !== DEFAULT_OPERATOR_CONTEXT.status) params.set("status", context.status);
  const query = params.toString();
  return safeRoute + (query ? `?${query}` : "");
}

/** A link target for a route string with the current context carried along (a path on Next.js). */
export function operatorContextHref(href: string, patch: OperatorContextPatch = {}) {
  return workspaceHref(operatorContextRoute(href, patch));
}

/** The route string (`#/section?query`) operatorContextHref links to. */
export function operatorContextRoute(href: string, patch: OperatorContextPatch = {}) {
  if (!href.startsWith("#/")) return href;
  const { route, query } = splitHash(href);
  const current = parseOperatorContext();
  const target = query ? parseOperatorContext(`${route}?${query}`) : current;
  const targetParams = query ? new URLSearchParams(query) : null;
  const next: OperatorContext = {
    window: patch.window ?? (query ? target.window : current.window),
    // A list-specific status query (for example the Overview flagged link)
    // intentionally clears an ambient focused license unless the target also
    // names one explicitly; otherwise the destination can reopen a detail and
    // hide the requested list.
    licenseId: query && targetParams?.has("status") && !targetParams.has("license") ? null : patch.licenseId !== undefined ? patch.licenseId : query ? target.licenseId : current.licenseId,
    status: patch.status ?? (query ? target.status : current.status),
  };
  const explicitKeys = query ? new URLSearchParams(query) : null;
  const routeKeys = new Set<ContextKey>(ROUTE_CONTEXT_KEYS[route] ?? []);
  for (const key of EXPLICIT_CONTEXT_KEYS[route] ?? []) if (explicitKeys?.has(key)) routeKeys.add(key);
  const built = buildOperatorHash(route, next, routeKeys);
  if (!query) return built;
  if (route === LICENSES_ROUTE && patch.status === undefined) return withLicenseStatusFilters(built, parseLicenseStatusFilters(targetParams?.get("status") ?? null) ?? []);
  if (route === NODES_ROUTE) return appendNodesViewQuery(built, query);
  if (route === INSIGHTS_ROUTE) return appendInsightsViewQuery(built, query);
  if (route === TASKS_ROUTE) return appendTasksViewQuery(built, query);
  if (route === TRENDS_ROUTE && patch.window === undefined) return appendTrendsViewQuery(built, query);
  return built;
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
  const currentHash = readWorkspaceHash();
  const { route, query } = splitHash(currentHash);
  const current = parseOperatorContext(currentHash);
  const next: OperatorContext = {
    window: patch.window ?? current.window,
    licenseId: patch.licenseId !== undefined ? patch.licenseId : current.licenseId,
    status: patch.status ?? current.status,
  };
  const safeRoute = routeForHash(currentHash);
  const explicitKeys = query ? new URLSearchParams(query) : null;
  const routeKeys = new Set<ContextKey>(ROUTE_CONTEXT_KEYS[safeRoute] ?? []);
  for (const key of EXPLICIT_CONTEXT_KEYS[safeRoute] ?? []) if (explicitKeys?.has(key)) routeKeys.add(key);
  const built = buildOperatorHash(safeRoute, next, routeKeys);
  const nextHash = route === LICENSES_ROUTE && patch.status === undefined
    ? withLicenseStatusFilters(built, parseLicenseStatusFilters(explicitKeys?.get("status") ?? null) ?? [])
    : route === NODES_ROUTE && query
    ? appendNodesViewQuery(built, query)
    : route === INSIGHTS_ROUTE && query
      ? appendInsightsViewQuery(built, query)
      : route === TASKS_ROUTE && query
        ? appendTasksViewQuery(built, query)
        : route === TRENDS_ROUTE && query && patch.window === undefined
          ? appendTrendsViewQuery(built, query)
          : built;
  if (currentHash !== nextHash) navigateWorkspace(nextHash);
}

export function useOperatorContext() {
  const [context, setContext] = useState<OperatorContext>(() => parseOperatorContext());
  useEffect(() => {
    const sync = () => setContext(parseOperatorContext());
    return subscribeWorkspaceLocation(sync);
  }, []);
  const update = useCallback((patch: OperatorContextPatch) => {
    updateOperatorContext(patch);
    setContext(parseOperatorContext());
  }, []);
  return { context, updateContext: update };
}
