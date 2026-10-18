import { useEffect, useState } from "react";
import { isValidOperatorContextQuery, parseOperatorContext, type OperatorContext } from "./operator-context.ts";

export type DashboardPage = "Overview" | "Nodes" | "Licenses" | "Insights" | "Trends" | "Rewards" | "Messages" | "Community Manager" | "License Pass" | "Tasks" | "Bridge" | "Account" | "Billing" | "Security" | "Settings";
export type DashboardPageDefinition = { name: DashboardPage; href: string; description: string };
export type DashboardNavigationGroup = { label: "Operate" | "Analyze" | "Support & distribution" | "System"; pages: readonly DashboardPageDefinition[] };

const OPERATE_PAGES = [
  { name: "Overview", href: "#/overview", description: "Your rewards and network participation at a glance." },
  { name: "Nodes", href: "#/nodes", description: "Compare earning-license rewards across your nodes." },
  { name: "Licenses", href: "#/licenses", description: "Your account-wide license inventory and distribution preparation." },
] as const satisfies readonly DashboardPageDefinition[];
const ANALYZE_PAGES = [
  { name: "Insights", href: "#/insights", description: "Turn returned rewards and fleet data into useful signals." },
  { name: "Trends", href: "#/trends", description: "Compare rewards, uptime, and earning-license activity." },
  { name: "Rewards", href: "#/rewards", description: "Your earnings, allocations, and payout history." },
] as const satisfies readonly DashboardPageDefinition[];
const SUPPORT_PAGES = [
  { name: "Community Manager", href: "#/community-manager", description: "NodeHub community care for your ULOs, with private cadence, protections and owner review." },
  { name: "Messages", href: "#/messages", description: "Review account messaging status and unread activity." },
  { name: "License Pass", href: "#/license-pass", description: "Hand a usable license to a new device as a link or a website embed." },
  { name: "Tasks", href: "#/tasks", description: "Inspect provider-reported task allocations and coverage." },
] as const satisfies readonly DashboardPageDefinition[];
const SYSTEM_PAGES = [
  { name: "Bridge", href: "#/bridge", description: "Transfers and assets moving between networks." },
  { name: "Account", href: "#/account", description: "Your NodeHub account, current plan, and usage." },
  { name: "Billing", href: "#/billing", description: "Subscription status, invoices, and secure billing actions." },
  { name: "Security", href: "#/security", description: "Verification status and account messages." },
  { name: "Settings", href: "#/settings", description: "Your current leasing and marketplace preferences." },
] as const satisfies readonly DashboardPageDefinition[];

export const DASHBOARD_NAVIGATION: readonly DashboardNavigationGroup[] = [
  { label: "Operate", pages: OPERATE_PAGES },
  { label: "Analyze", pages: ANALYZE_PAGES },
  { label: "Support & distribution", pages: SUPPORT_PAGES },
  { label: "System", pages: SYSTEM_PAGES },
];
export const DASHBOARD_PAGES: readonly DashboardPageDefinition[] = DASHBOARD_NAVIGATION.flatMap(group => group.pages);

export const INSIGHTS_VIEWS = ["overview", "network", "reward-review"] as const;
export type InsightsView = typeof INSIGHTS_VIEWS[number];
export const INSIGHTS_PERIODS = ["7D", "30D", "90D", "All"] as const;
export type InsightsPeriod = typeof INSIGHTS_PERIODS[number];
export const LICENSE_DETAIL_SECTIONS = ["overview", "history", "messages", "identifiers"] as const;
export type LicenseDetailSection = typeof LICENSE_DETAIL_SECTIONS[number];
export const LICENSE_SORT_KEYS = ["alias", "status", "uptime", "rewards", "leaseEnd"] as const;
export type LicenseSortKey = typeof LICENSE_SORT_KEYS[number];
export const LICENSE_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type LicenseSortDirection = typeof LICENSE_SORT_DIRECTIONS[number];

/** First click on a column uses this direction. Rewards and uptime start at the top of the range. */
export const LICENSE_SORT_PRIMARY_DIRECTION: Record<LicenseSortKey, LicenseSortDirection> = Object.freeze({
  alias: "asc",
  status: "asc",
  uptime: "desc",
  rewards: "desc",
  leaseEnd: "asc",
});

export type LicenseViewState = {
  query: string;
  sortBy: LicenseSortKey;
  sortDirection: LicenseSortDirection;
  detailTab: LicenseDetailSection | null;
};

export const DEFAULT_LICENSE_VIEW_STATE: LicenseViewState = Object.freeze({ query: "", sortBy: "rewards", sortDirection: "desc", detailTab: null });
const LICENSE_VIEW_QUERY_KEYS = ["license_q", "license_sort", "license_dir", "license_tab"] as const;
const LICENSE_QUERY_MAX_LENGTH = 120;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const LICENSE_ROUTE_REF_PREFIX = "lr_";
const LICENSE_ROUTE_REF_STORAGE_PREFIX = "nodehub:license-route-ref:v1:";
const licenseRouteRefMemory = new Map<string, Record<string, string>>();
const LEGACY_NETWORK_ROUTE = "#/network-incentives";
const LEGACY_DISPENSER_ROUTE = "#/dispenser";
const INSIGHTS_ROUTE = "#/insights";
const LICENSE_PASS_ROUTE = "#/license-pass";

function splitHash(hash: string) {
  const question = hash.indexOf("?");
  return question < 0 ? { route: hash, query: "" } : { route: hash.slice(0, question), query: hash.slice(question + 1) };
}
function readHash() { return typeof window === "undefined" ? "" : window.location.hash; }

function readSearch() { return typeof window === "undefined" ? "" : window.location.search; }

function stableRouteScope(value: string) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function routeRefStorage(identity: string) {
  const scope = stableRouteScope(identity.toLocaleLowerCase());
  if (typeof window === "undefined") return null;
  try { return window.sessionStorage; } catch { return null; }
}

function readRouteRefMap(identity: string) {
  const scope = stableRouteScope(identity.toLocaleLowerCase());
  const stored = routeRefStorage(identity);
  if (stored) {
    try {
      const parsed = JSON.parse(stored.getItem(`${LICENSE_ROUTE_REF_STORAGE_PREFIX}${scope}`) ?? "{}");
      if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
    } catch { /* fall through to the in-memory map */ }
  }
  return licenseRouteRefMemory.get(scope) ?? {};
}

function writeRouteRefMap(identity: string, map: Record<string, string>) {
  const scope = stableRouteScope(identity.toLocaleLowerCase());
  licenseRouteRefMemory.set(scope, map);
  const stored = routeRefStorage(identity);
  try { stored?.setItem(`${LICENSE_ROUTE_REF_STORAGE_PREFIX}${scope}`, JSON.stringify(map)); } catch { /* best effort; the memory map still protects this session */ }
}

function newRouteRef() {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replaceAll("-", "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${LICENSE_ROUTE_REF_PREFIX}${random}`;
}

/** Create an account-scoped opaque reference for a generated license link. */
export function createLicenseRouteRef(identity: string, licenseId: string) {
  if (!identity || identity === "anonymous" || !licenseId) return licenseId;
  const map = readRouteRefMap(identity);
  const existing = Object.entries(map).find(([, value]) => value === licenseId)?.[0];
  if (existing) return existing;
  const reference = newRouteRef();
  const entries = Object.entries({ ...map, [reference]: licenseId }).slice(-64);
  writeRouteRefMap(identity, Object.fromEntries(entries));
  return reference;
}

/** Resolve a route reference without accepting an unknown token as an ID. */
export function resolveLicenseRouteRef(identity: string, value: string | null | undefined) {
  if (!value) return null;
  if (!value.startsWith(LICENSE_ROUTE_REF_PREFIX)) return value;
  return readRouteRefMap(identity)[value] ?? null;
}

function singleSearchValue(params: URLSearchParams, key: string) {
  return params.getAll(key).length === 1 ? params.get(key) : null;
}

function normalizeLicenseQuery(value: string | null) {
  if (value === null || CONTROL_CHARACTERS.test(value)) return DEFAULT_LICENSE_VIEW_STATE.query;
  const normalized = value.trim();
  return normalized.length <= LICENSE_QUERY_MAX_LENGTH ? normalized : DEFAULT_LICENSE_VIEW_STATE.query;
}

function isLicenseSortKey(value: string | null): value is LicenseSortKey {
  return value != null && (LICENSE_SORT_KEYS as readonly string[]).includes(value);
}

function isLicenseSortDirection(value: string | null): value is LicenseSortDirection {
  return value != null && (LICENSE_SORT_DIRECTIONS as readonly string[]).includes(value);
}

function isLicenseDetailSection(value: string | null): value is LicenseDetailSection {
  return value != null && (LICENSE_DETAIL_SECTIONS as readonly string[]).includes(value);
}

/**
 * License inventory/detail state lives in the document query so a reload or a
 * browser back/forward traversal can restore the operator's view. The hash
 * remains owned by operator-context; keeping these keys in `location.search`
 * avoids teaching that shared validator about license-only UI state.
 */
export function parseLicenseViewState(search = readSearch()): LicenseViewState {
  const params = new URLSearchParams(search);
  const query = singleSearchValue(params, "license_q");
  const sort = singleSearchValue(params, "license_sort");
  const direction = singleSearchValue(params, "license_dir");
  const tab = singleSearchValue(params, "license_tab");
  const sortBy = isLicenseSortKey(sort) ? sort : DEFAULT_LICENSE_VIEW_STATE.sortBy;
  return {
    query: normalizeLicenseQuery(query),
    sortBy,
    sortDirection: isLicenseSortDirection(direction) ? direction : LICENSE_SORT_PRIMARY_DIRECTION[sortBy],
    detailTab: isLicenseDetailSection(tab) ? tab : DEFAULT_LICENSE_VIEW_STATE.detailTab,
  };
}

function writeLicenseSearch(state: LicenseViewState, search: string) {
  const params = new URLSearchParams(search);
  for (const key of LICENSE_VIEW_QUERY_KEYS) params.delete(key);
  const query = normalizeLicenseQuery(state.query);
  const sort = isLicenseSortKey(state.sortBy) ? state.sortBy : DEFAULT_LICENSE_VIEW_STATE.sortBy;
  const direction = isLicenseSortDirection(state.sortDirection) ? state.sortDirection : LICENSE_SORT_PRIMARY_DIRECTION[sort];
  if (query) params.set("license_q", query);
  if (sort !== DEFAULT_LICENSE_VIEW_STATE.sortBy || direction !== LICENSE_SORT_PRIMARY_DIRECTION[sort]) params.set("license_sort", sort);
  if (direction !== LICENSE_SORT_PRIMARY_DIRECTION[sort]) params.set("license_dir", direction);
  if (isLicenseDetailSection(state.detailTab) && state.detailTab !== "overview") params.set("license_tab", state.detailTab);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** Replace only the license view keys, preserving unrelated browser query state. */
export function replaceLicenseViewState(patch: Partial<LicenseViewState>) {
  if (typeof window === "undefined") return;
  const current = parseLicenseViewState(window.location.search);
  const next = { ...current, ...patch };
  const search = writeLicenseSearch(next, window.location.search);
  const url = `${window.location.pathname}${search}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", url);
}

export function canonicalizeLegacyHash(hash: string) {
  const { route, query } = splitHash(hash);
  if (route !== LEGACY_NETWORK_ROUTE && route !== LEGACY_DISPENSER_ROUTE) return null;
  if (!isValidOperatorContextQuery(hash)) return null;
  const source = new URLSearchParams(query);
  const params = new URLSearchParams();
  if (route === LEGACY_NETWORK_ROUTE) params.set("view", "network");
  for (const key of ["window", "license", "status"]) {
    const value = source.get(key);
    if (value !== null) params.set(key, value);
  }
  const target = route === LEGACY_NETWORK_ROUTE ? INSIGHTS_ROUTE : LICENSE_PASS_ROUTE;
  const next = params.toString();
  return target + (next ? `?${next}` : "");
}

function periodFromWindow(window: OperatorContext["window"]): InsightsPeriod {
  if (window === "7d") return "7D";
  if (window === "30d") return "30D";
  if (window === "all") return "All";
  return "7D";
}
export type InsightsState = { view: InsightsView; period: InsightsPeriod };
export function parseInsightsState(hash = readHash()): InsightsState {
  const canonical = canonicalizeLegacyHash(hash) ?? hash;
  const { route, query } = splitHash(canonical);
  if (route !== INSIGHTS_ROUTE || !isValidOperatorContextQuery(canonical)) return { view: "overview", period: "7D" };
  const params = new URLSearchParams(query);
  const viewValue = params.get("view");
  const periodValue = params.get("period");
  const view = INSIGHTS_VIEWS.includes(viewValue as InsightsView) ? viewValue as InsightsView : "overview";
  const period = INSIGHTS_PERIODS.includes(periodValue as InsightsPeriod) ? periodValue as InsightsPeriod : periodFromWindow(parseOperatorContext(canonical).window);
  return { view, period };
}

export function buildInsightsHash({ view = "overview", period = "7D", context = parseOperatorContext() }: { view?: InsightsView; period?: InsightsPeriod; context?: OperatorContext } = {}) {
  const params = new URLSearchParams();
  if (view !== "overview") params.set("view", view);
  if (period !== "7D") params.set("period", period);
  if (context.window !== "30d") params.set("window", context.window);
  if (context.licenseId) params.set("license", context.licenseId);
  const query = params.toString();
  return INSIGHTS_ROUTE + (query ? `?${query}` : "");
}

export function pageFromHash(hash: string): DashboardPage {
  const canonical = canonicalizeLegacyHash(hash) ?? hash;
  if (!isValidOperatorContextQuery(canonical)) return "Overview";
  return DASHBOARD_PAGES.find(page => page.href === splitHash(canonical).route)?.name ?? "Overview";
}

export function useDashboardPage() {
  const [, setHashRevision] = useState(0);
  const read = () => {
    const raw = window.location.hash;
    const canonical = canonicalizeLegacyHash(raw);
    if (canonical && canonical !== raw) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${canonical}`);
      return pageFromHash(canonical);
    }
    return pageFromHash(raw);
  };
  const [page, setPage] = useState<DashboardPage>(() => pageFromHash(typeof window === "undefined" ? "" : window.location.hash));
  useEffect(() => {
    const update = () => { setPage(read()); setHashRevision(value => value + 1); };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => { document.title = `${page} · NodeHub`; }, [page]);
  return page;
}
