import { useEffect, useState } from "react";
import { isValidOperatorContextQuery, parseOperatorContext, type OperatorContext } from "./operator-context.ts";

export type DashboardPage = "Overview" | "Nodes" | "Licenses" | "Insights" | "Trends" | "Rewards" | "Messages" | "License Pass" | "Tasks" | "Bridge" | "Security" | "Settings";
export type DashboardPageDefinition = { name: DashboardPage; href: string; description: string };
export type DashboardNavigationGroup = { label: "Operate" | "Analyze" | "Support & distribution" | "System"; pages: readonly DashboardPageDefinition[] };

const OPERATE_PAGES = [
  { name: "Overview", href: "#/overview", description: "Your rewards and network participation at a glance." },
  { name: "Nodes", href: "#/nodes", description: "Operate fleet coverage, exceptions, and license drilldowns." },
  { name: "Licenses", href: "#/licenses", description: "Your account-wide license inventory and distribution preparation." },
] as const satisfies readonly DashboardPageDefinition[];
const ANALYZE_PAGES = [
  { name: "Insights", href: "#/insights", description: "Turn returned rewards and fleet data into useful signals." },
  { name: "Trends", href: "#/trends", description: "Compare rewards, uptime, and earning-license activity." },
  { name: "Rewards", href: "#/rewards", description: "Your earnings, allocations, and payout history." },
] as const satisfies readonly DashboardPageDefinition[];
const SUPPORT_PAGES = [
  { name: "Messages", href: "#/messages", description: "Review account messaging status and unread activity." },
  { name: "License Pass", href: "#/license-pass", description: "Hand a usable license to a new device as a link or a website embed." },
  { name: "Tasks", href: "#/tasks", description: "Inspect provider-reported task allocations and coverage." },
] as const satisfies readonly DashboardPageDefinition[];
const SYSTEM_PAGES = [
  { name: "Bridge", href: "#/bridge", description: "Transfers and assets moving between networks." },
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

export const INSIGHTS_VIEWS = ["overview", "network"] as const;
export type InsightsView = typeof INSIGHTS_VIEWS[number];
export const INSIGHTS_PERIODS = ["7D", "30D", "90D", "All"] as const;
export type InsightsPeriod = typeof INSIGHTS_PERIODS[number];
const LEGACY_NETWORK_ROUTE = "#/network-incentives";
const LEGACY_DISPENSER_ROUTE = "#/dispenser";
const INSIGHTS_ROUTE = "#/insights";
const LICENSE_PASS_ROUTE = "#/license-pass";

function splitHash(hash: string) {
  const question = hash.indexOf("?");
  return question < 0 ? { route: hash, query: "" } : { route: hash.slice(0, question), query: hash.slice(question + 1) };
}
function readHash() { return typeof window === "undefined" ? "" : window.location.hash; }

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
  if (view === "network") params.set("view", "network");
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
