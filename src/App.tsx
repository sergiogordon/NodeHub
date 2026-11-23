/**
 * The client-side workspace: sign-in, the dashboard shell, and every
 * workspace page (Overview, Licenses, Nodes, Rewards, Messages, Insights,
 * Billing, Settings and so on).
 *
 * How it is mounted
 *   The Next.js app renders a prerendered frame first and loads this module
 *   afterwards (app/(workspace)/workspace-app.tsx). It stays mounted while
 *   the route segment changes, so session state and caches survive moving
 *   between pages. The Vite entry (src/main.tsx) mounts the same component
 *   for local development without Next.js.
 *
 * Where its data comes from
 *   Every read goes through src/lib/bff-client.ts to `/api/*`. The browser
 *   never talks to the uNetwork provider directly; the server holds the
 *   provider session. Entry reads for Overview and Licenses can arrive
 *   already streamed in the HTML (app/(workspace)/server-reads.tsx and
 *   src/lib/session-read-cache.ts) so the first paint does not wait on a
 *   second round trip.
 *
 * Secondary workspaces are loaded lazily and warmed after sign-in, so the
 * first dashboard chunk stays small.
 */
import { setSessionReadScope, clearSessionReads, warmWorkspaceReads } from "./lib/session-read-cache";
import { warmTasks } from "./lib/task-resources";
import { useDashboardLayouts } from "./lib/dashboard-layouts";
import { rewardBalanceItems } from "./lib/dashboard-metrics";
import { clearMessageInboxCache, warmMessageInbox } from './lib/message-inbox';
import { createElement, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Check, Copy, Download, LoaderCircle, LogOut, RefreshCw } from "lucide-react";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { DataTable } from "./components/data-table";
import { MetricStrip } from "./components/metric-strip";
import { formatDate as dateLabel, formatRewardsUsd as reward, formatTimestampUtc } from "./lib/reward-format";
import { RewardValuationNote } from "./components/reward-valuation-note";
import { getAccountStatus, getBridgeConfig, getBridgeOverview, getDashboardSummary, getLicensePendingRewards, getStatisticsOverview, getRewardsWithdrawals, getRewardsAllocations, type PageInfo, type RewardsHistory, type ReadEnvelope, type DashboardSummary, type LicensePendingRewards, type BridgeOverview, type AccountStatus, type EarningLicenseCounts, type LicenseInventorySnapshot, type LicenseRecord } from "./lib/bff-client";
import { getInjectedWalletProvider, initialWalletConnectionState, readWalletConnection, requestWalletConnection, WalletRequestCancelled } from "./lib/wallet";
import { endDemoSession, getAccountSession, signIn, signOut, signedOutSession, startDemoSession, SignInError, type AccountSession } from "./lib/session";
import { connectionPresentation } from "./lib/connection-state";
import { ConnectAccountCard } from "./components/account-connection";
import { clearResourceCache, startResourceRead, type Resource } from "./lib/resource-state";
import { createLicenseRouteRef, parseInsightsState, parseLicenseViewState, replaceLicenseViewState, resolveLicenseRouteRef, useDashboardPage, type LicenseDetailSection } from "./lib/navigation";
import { shouldAutoStartLicenseRewardScan } from "./lib/license-reward-scan";
import { DashboardShell } from "./components/dashboard-shell";
import { navigateWorkspace } from "./lib/workspace-location";
import type { HistoryContext } from "./components/license-history";
import type { LicenseEvaluationState } from "./components/license-inspector";
import type { LicenseSearchMatch } from "./components/workspace-search";
import { carryLicenseStatusFilters, operatorContextHref, useOperatorContext } from "./lib/operator-context";
import { sourceLabel } from "./lib/source-labels";
import { downloadCsv } from "./lib/csv";
import { chainIdLabel, chainRoute, formatWei, hasChainId, titleCaseStatus } from "./lib/display-format";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";
import { useLicenseDayRewards, withDayRewards } from "./lib/license-day-rewards";
import { invalidateLicenseInventory, licenseInventoryStatus, useLicenseInventorySnapshot, type LicenseInventoryStatus } from "./lib/license-directory-search";
import { useTheme } from "./lib/theme";
import { useLicenseIdsMasked } from "./lib/license-display";
import { licenseNavigation } from "./lib/license-navigation";
import type { LicensePassHandoff } from "./lib/license-pass";
import { DailyAllocationsProvider } from "./components/daily-allocations-provider";
import { useFleetPerformanceScan, type FleetScanResource } from "./lib/fleet-scan-resource";
import { NodesWorkspace } from "./components/nodes-workspace";

// Keep secondary workspaces out of the initial dashboard chunk; warm their
// modules after sign-in so navigation reuses the same lazy import promise.
type SyncComponentRegistry = Record<string, ComponentType<any>>;

// The distribution handoff is account-scoped App state. It carries the session
// it belongs to as well as the identity, so a sign-out or a same-wallet
// re-login starts from an empty selection instead of the previous session's.
type DistributionHandoff = LicensePassHandoff & { sessionKey: string };

function syncComponent(name: string) {
  const registry = (globalThis as typeof globalThis & { __NODEHUB_SYNC_COMPONENTS__?: SyncComponentRegistry }).__NODEHUB_SYNC_COMPONENTS__;
  return registry?.[name];
}

const workspaceLoaders: (() => Promise<any>)[] = [];

function adaptiveLazy(name: string, loader: () => Promise<any>): ComponentType<any> {
  let pending: Promise<any> | null = null;
  let Ready: ComponentType<any> | null = null;
  const load = () => pending ??= loader().then(module => { Ready = module.default; return module; }).catch(error => { pending = null; throw error; });
  workspaceLoaders.push(load);
  const Loaded = lazy(load) as ComponentType<any>;
  return function AdaptiveComponent(props: any) {
    const Override = syncComponent(name);
    return createElement(Override ?? Ready ?? Loaded, props);
  };
}

const LazyInsightsWorkspace = adaptiveLazy("InsightsWorkspace", () => import("./components/insights-workspace").then(module => ({ default: module.InsightsWorkspace })));
const LazyTasksWorkspace = adaptiveLazy("TasksWorkspace", () => import("./components/tasks-workspace").then(module => ({ default: module.TasksWorkspace })));
const LazyDispenserWorkspace = adaptiveLazy("DispenserWorkspace", () => import("./components/dispenser-workspace").then(module => ({ default: module.DispenserWorkspace })));
const LazyCommunityManager = adaptiveLazy("CommunityManager", () => import("./components/community-manager").then(module => ({ default: module.CommunityManagerWorkspace })));
const LazyMessagesWorkspace = adaptiveLazy("MessagesWorkspace", () => import("./components/messages-workspace").then(module => ({ default: module.MessagesWorkspace })));
const LazyNetworkIncentivesDetail = adaptiveLazy("NetworkIncentivesDetail", () => import("./components/network-incentives-workspace").then(module => ({ default: module.NetworkIncentivesDetail })));
const LazyTrends = adaptiveLazy("Trends", () => import("./components/trends-workspace").then(module => ({ default: module.Trends })));
const LazyEarningLicenses = adaptiveLazy("EarningLicenses", () => import("./components/earning-licenses").then(module => ({ default: module.EarningLicenses })));
const LazyOverview = adaptiveLazy("Overview", () => import("./components/overview-dashboard").then(module => ({ default: module.Overview })));
const LazyLicenseDetail = adaptiveLazy("LicenseDetail", () => import("./components/license-detail").then(module => ({ default: module.LicenseDetail })));
const LazyWorkspaceSearch = lazy(() => import("./components/workspace-search"));
const LazyLicenseInventory = adaptiveLazy("LicenseInventory", () => import("./components/license-inventory").then(module => ({ default: module.LicenseInventory })));
const LazySettingsWorkspace = adaptiveLazy("SettingsWorkspace", () => import("./components/settings-workspace").then(module => ({ default: module.SettingsWorkspace })));
const LazyLunaSettings = adaptiveLazy("LunaSettings", () => import("./components/luna-settings").then(module => ({ default: module.LunaSettings })));
const LazyAutomationWorkspace = adaptiveLazy("AutomationWorkspace", () => import("./components/automation-workspace").then(module => ({ default: module.AutomationWorkspace })));
const LazyRewardReviewWorkspace = adaptiveLazy("RewardReviewWorkspace", () => import("./components/reward-review-workspace").then(module => ({ default: module.RewardReviewWorkspace })));
const LazyAccountPlanSummary = adaptiveLazy("AccountPlanSummary", () => import("./components/account-plan-summary").then(module => ({ default: module.AccountPlanSummary })));
const LazyBillingWorkspace = adaptiveLazy("BillingWorkspace", () => import("./components/billing-workspace").then(module => ({ default: module.BillingWorkspace })));

type DeferredEarningLicensesProps = ComponentProps<typeof LazyEarningLicenses> & { sourceReady: boolean };
export function shouldRenderDeferredEarningLicenses(authenticated: boolean, active: string, insightsView: string) {
  return authenticated && (active === "Nodes" || active === "Insights" && insightsView === "overview");
}
function DeferredEarningLicenses(props: DeferredEarningLicensesProps) {
  const target = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(() => Boolean(props.initialCounts));
  useEffect(() => {
    if (props.initialCounts) setReady(true);
  }, [props.initialCounts]);
  useEffect(() => {
    if (ready || !props.sourceReady) return;
    const node = target.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setReady(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setReady(true);
        observer.disconnect();
      }
    }, { rootMargin: "240px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [props.sourceReady, ready]);
  return ready ? <LazyEarningLicenses {...props} /> : <div ref={target} aria-hidden="true" className="h-px" />;
}

function WorkspaceLoading() {
  return <p role="status" className="loading-line flex items-center gap-3 text-sm"><LoaderCircle className="animate-spin" size={16} aria-hidden="true" />Loading workspace…</p>;
}

function OverviewLoading() {
  return <div className="overview-loading" role="status" aria-busy="true">
    <span className="sr-only">Loading your account…</span>
    <div className="overview-loading-kpis" aria-hidden="true">{[1, 2, 3, 4].map(item => <div className="overview-loading-kpi" key={item}><span className="ui-skeleton overview-loading-label" /><span className="ui-skeleton overview-loading-value" /><span className="ui-skeleton overview-loading-detail" /></div>)}</div>
    <div className="overview-loading-main" aria-hidden="true"><div className="ui-skeleton overview-loading-attention" /><div className="overview-loading-grid"><div className="ui-skeleton overview-loading-chart" /><div className="ui-skeleton overview-loading-network" /></div></div>
  </div>;
}

const shortAddress = (address: string) => address.slice(0, 6) + "…" + address.slice(-4);
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const loadSummary = (signal?: AbortSignal) => getDashboardSummary(undefined, signal);
const loadBridge = (signal?: AbortSignal) => getBridgeOverview(undefined, signal);
const loadAccount = (signal?: AbortSignal) => getAccountStatus(undefined, signal);
const loadPublicConfig = (signal?: AbortSignal) => getBridgeConfig(undefined, signal);
function RecordDetails({ label, fields, children }: { label: string; fields: Array<[string, ReactNode]>; children?: ReactNode }) {
  return <details className="record-details min-w-40 max-w-sm"><summary className="cursor-pointer font-semibold text-[var(--blue)]">{label}</summary><dl className="record-details-list mt-3 space-y-3">{fields.map(([name, value]) => <div key={name}><dt className="text-xs text-[var(--text-subtle)]">{name}</dt><dd className="mt-1 whitespace-normal break-all text-sm">{value ?? "—"}</dd></div>)}</dl>{children && <div className="mt-3">{children}</div>}</details>;
}
function useWallet() {
  const [wallet, setWallet] = useState(initialWalletConnectionState);
  const refreshWallet = useCallback(async () => {
    const next = await readWalletConnection();
    setWallet(next);
    return next;
  }, []);
  useEffect(() => {
    const provider = getInjectedWalletProvider(); let active = true;
    const refresh = () => { void readWalletConnection(provider).then(next => { if (active) setWallet(next); }); };
    refresh(); provider?.on?.("accountsChanged", refresh); provider?.on?.("chainChanged", refresh);
    return () => { active = false; provider?.removeListener?.("accountsChanged", refresh); provider?.removeListener?.("chainChanged", refresh); };
  }, []);
  const connect = async (signal?: AbortSignal) => {
    setWallet({ ...initialWalletConnectionState, message: "Waiting for your wallet…" });
    try {
      const next = await requestWalletConnection(undefined, signal);
      setWallet(next);
      return next;
    } catch (error) {
      if (error instanceof WalletRequestCancelled) {
        setWallet({ ...initialWalletConnectionState, status: "disconnected", message: "Wallet connection was cancelled." });
      }
      throw error;
    }
  };
  const cancelConnection = useCallback(() => {
    setWallet(current => current.status === "connected" ? current : { ...initialWalletConnectionState, status: "disconnected", message: "Wallet connection was cancelled." });
  }, []);
  return { wallet, connect, cancelConnection, refreshWallet };
}
function useResource<T>(enabled: boolean, loader: (signal?: AbortSignal) => Promise<ReadEnvelope<T>>, identity: string, revision: number, onUnauthorized?: () => void, options: { cacheKey?: string; scopeKey?: string } = {}) {
  const empty: Resource<T> = { identity, data: null, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] };
  const [result, setResult] = useState<Resource<T>>(empty);
  const resultRef = useRef(result);
  resultRef.current = result;
  useEffect(() => {
    if (enabled) {
      let stop = () => {};
      const read = () => { stop(); stop = startResourceRead(identity, loader, setResult, onUnauthorized, { previous: resultRef.current, cacheKey: options.cacheKey, scopeKey: options.scopeKey }); };
      read();
      // Keep warm entry data current without blanking it or repeating scans.
      const timer = setInterval(() => { if (document.visibilityState === "visible" && !resultRef.current.loading) read(); }, 60_000);
      return () => { clearInterval(timer); stop(); };
    }
    setResult({ identity, data: null, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] });
  }, [enabled, loader, identity, revision, onUnauthorized, options.cacheKey, options.scopeKey]);
  return enabled && result.identity === identity ? result : empty;
}

/**
 * Expensive secondary reads should not compete with the first route paint. The
 * fallback timer keeps this deterministic in browsers without idle callbacks,
 * while still cancelling the read when the operator leaves the route first.
 */
function useDeferredRouteRead(enabled: boolean, delayMs = 200) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setReady(false);
      return;
    }
    let cancelled = false;
    const activate = () => { if (!cancelled) setReady(true); };
    const idleId = typeof window !== "undefined" && "requestIdleCallback" in window
      ? window.requestIdleCallback(activate, { timeout: delayMs * 2 })
      : null;
    const timer = window.setTimeout(activate, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (idleId !== null && "cancelIdleCallback" in window) window.cancelIdleCallback(idleId);
    };
  }, [delayMs, enabled]);
  return enabled && ready;
}
function Surface<T>({ value, children, onRetry, loadingFallback }: { value: Resource<T>; children: (data: T, missing: string[]) => ReactNode; onRetry?: () => Promise<void>; loadingFallback?: ReactNode }) {
  if (value.loading && !value.data) return loadingFallback ?? <p role="status" className="loading-line flex items-center gap-3 text-sm"><LoaderCircle className="animate-spin" size={16} aria-hidden="true" />Loading your account…</p>;
  if (value.error && !value.data) return <Card role="alert" className="state-callout"><CardContent className="p-6 text-sm"><p>{value.error}</p>{onRetry && <Button className="mt-4" variant="outline" size="sm" onClick={() => void onRetry()}><RefreshCw size={14} aria-hidden="true" />Retry account read</Button>}</CardContent></Card>;
  if (!value.data) return null;
  const refreshError = value.refreshError ?? (value.error ? "The latest data could not be refreshed. Showing the last successful snapshot." : null);
  return <>{value.loading && <p role="status" className="refreshing-line">Refreshing account data…</p>}{refreshError && <div role="status" className="state-callout state-callout-refresh mb-5 p-4 text-sm"><span>{refreshError}</span>{onRetry && <Button className="mt-3" variant="outline" size="sm" onClick={() => void onRetry()}><RefreshCw size={14} aria-hidden="true" />Retry account read</Button>}</div>}{value.partial && <div role="status" className="state-callout state-callout-info mb-5 px-4 py-3 text-sm">{value.missing.length ? "Some records are temporarily unavailable. Showing the data that loaded." : "Some optional details are unavailable. Showing the metrics that loaded."}{value.missing.length > 0 && <details className="mt-2 text-xs"><summary>What’s unavailable</summary><ul className="mt-2 list-disc space-y-1 pl-4">{Array.from(new Set(value.missing.map(sourceLabel))).map(label => <li key={label}>{label}</li>)}</ul></details>}</div>}{children(value.data, value.missing)}</>;
}
function Empty({ children }: { children: ReactNode }) { return <p className="py-10 text-center text-sm text-[var(--text-muted)]">{children}</p>; }
// Rewards is the account reward-record surface: balances first, then the
// allocation window this page owns, then the allocation/withdrawal records.
// The account 24H and 7D totals stay on Overview and the daily series stays in
// Trends, so a repeated reward metric is not rendered three times.
function Rewards({ data, missing }: { data: DashboardSummary; missing: string[] }) {
  const hasBalances = data.balanceMicros != null || data.pendingMicros != null || data.recordedMicros != null;
  return <><MetricStrip label="Reward balances" items={rewardBalanceItems(data, missing)} />
    <section className="account-section" aria-label="Reward window">
      <dl className="account-facts"><div><dt>This week (UTC)</dt><dd>{reward(data.rewardWindows?.thisWeekMicros)}</dd></div></dl>
      {!hasBalances && <p className="panel-note mt-3">No reward balances have been returned for this account yet.</p>}
      <p className="panel-note mt-3">Recorded rewards are a lifetime total, not proof of payment. Completed withdrawals are listed below.</p>
      <RewardValuationNote />
      <a href={operatorContextHref("#/trends")} className="section-link">Compare reward history over time<ArrowRight size={15} aria-hidden="true" /></a>
    </section>
  </>;
}
function Licenses({ snapshot, snapshotStatus, onRefreshInventory, scan: fleetScan, scanDisabled = false, pendingRewards, pendingRewardsUnavailable, historyContext, initialSelectedIds = [], onPrepareDistribution, workingState, onWorkingStateChange, searchMatch }: { snapshot: Resource<LicenseInventorySnapshot> | null; snapshotStatus: LicenseInventoryStatus; onRefreshInventory: () => void; scan?: FleetScanResource; scanDisabled?: boolean; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable?: boolean; historyContext?: HistoryContext; initialSelectedIds?: string[]; onPrepareDistribution?: (licenseIds: string[]) => void; workingState?: import("./components/license-inventory").LicenseInventoryWorkingState; onWorkingStateChange?: (patch: Partial<import("./components/license-inventory").LicenseInventoryWorkingState>) => void; searchMatch?: LicenseSearchMatch }) {
  const { context, updateContext } = useOperatorContext();
  const routeIdentity = historyContext?.identity ?? "anonymous";
  const routeLicenseId = resolveLicenseRouteRef(routeIdentity, context.licenseId);
  const [selectedLicense, setSelectedLicense] = useState<string | null>(routeLicenseId);
  const [selectedRecord, setSelectedRecord] = useState<LicenseRecord | null>(null);
  const [evaluationByLicense, setEvaluationByLicense] = useState<Record<string, LicenseEvaluationState>>({});
  const [verifiedAliases, setVerifiedAliases] = useState<Record<string, string>>({});
  const [navigationRows, setNavigationRows] = useState<LicenseRecord[] | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const rewardScanCatalogKey = useRef<string | null>(null);
  const rows = snapshot?.data?.licenses;
  const dayRewards = useLicenseDayRewards(historyContext?.identity, historyContext?.revision ?? 0, historyContext?.onUnauthorized);
  const scan = useMemo(() => fleetScan?.data ? { ...fleetScan, data: { ...fleetScan.data, rows: withDayRewards(fleetScan.data.rows, dayRewards.rewards) } } : fleetScan, [dayRewards.rewards, fleetScan]);
  useEffect(() => {
    const owner = historyContext?.identity;
    if (scanDisabled || !scan || !owner || owner === "anonymous" || owner === "signed-out" || scan.resource?.loading) return;
    const visitKey = `${owner}:${historyContext?.revision ?? 0}`;
    if (rewardScanCatalogKey.current !== visitKey) {
      rewardScanCatalogKey.current = visitKey;
      if (!scan.data || Date.now() - Date.parse(scan.data.fetchedAt) > 120_000) scan.refresh();
      return;
    }
    const catalog = snapshot?.data;
    if (!catalog || !shouldAutoStartLicenseRewardScan({
      owner,
      coverage: catalog.coverage,
      phase: snapshotStatus.phase,
      partial: snapshot?.partial,
      refreshing: snapshotStatus.refreshing,
      scanLoading: scan.resource?.loading,
    })) return;
    const catalogTime = catalog.indexedAt ? Date.parse(catalog.indexedAt) : Number.NaN;
    const reportTime = scan.data?.fetchedAt ? Date.parse(scan.data.fetchedAt) : Number.NaN;
    if (!Number.isFinite(catalogTime) || !Number.isFinite(reportTime) || reportTime >= catalogTime) return;
    scan.refresh();
  }, [historyContext?.identity, historyContext?.revision, scan, scanDisabled, snapshot?.data, snapshot?.partial, snapshotStatus.phase, snapshotStatus.refreshing]);
  const inventory = useMemo(() => rows?.map(row => Object.hasOwn(verifiedAliases, row.id) ? { ...row, alias: verifiedAliases[row.id] } : row), [rows, verifiedAliases]);
  // A just-returned account search can be newer than the inventory cache.
  const inventoryIndexedAt = snapshotStatus.phase === "ready" && snapshot?.data?.delivery !== "prefix" ? snapshot?.data?.indexedAt : null;
  const searchFallback = searchMatch?.license.id === selectedLicense && (!inventoryIndexedAt || Date.parse(inventoryIndexedAt) < Date.parse(searchMatch.indexedAt))
    ? searchMatch.license : undefined;
  const selected = selectedRecord?.id === selectedLicense ? selectedRecord : inventory?.find(row => row.id === selectedLicense) ?? searchFallback;
  const performance = scan?.data?.rows ?? [];
  const performanceByLicense = useMemo(() => new Map(performance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performance]);
  const selectedPerformance = selected ? performanceByLicense.get(selected.id) : undefined;
  const navigation = useMemo(() => licenseNavigation(navigationRows ?? inventory ?? [], selectedLicense, { preserveOrder: true }), [inventory, navigationRows, selectedLicense]);
  const { masked } = useLicenseIdsMasked(historyContext?.identity ?? "anonymous");
  const previousRouteLicense = useRef<string | null>(routeLicenseId);
  useEffect(() => {
    setSelectedLicense(routeLicenseId);
    setSelectedRecord(current => current?.id === routeLicenseId ? current : routeLicenseId ? inventory?.find(row => row.id === routeLicenseId) ?? null : null);
    if (previousRouteLicense.current && !routeLicenseId) window.setTimeout(() => openerRef.current?.focus(), 0);
    previousRouteLicense.current = routeLicenseId;
    if (context.licenseId && routeLicenseId) {
      const reference = createLicenseRouteRef(routeIdentity, routeLicenseId);
      if (reference !== context.licenseId) updateContext({ licenseId: reference });
    }
  }, [context.licenseId, inventory, routeIdentity, routeLicenseId, updateContext]);
  const openLicense = useCallback((license: LicenseRecord, opener?: HTMLButtonElement, section: LicenseDetailSection = "overview") => {
    replaceLicenseViewState({ detailTab: section });
    setSelectedLicense(license.id);
    setSelectedRecord(license);
    updateContext({ licenseId: createLicenseRouteRef(routeIdentity, license.id) });
    if (opener) openerRef.current = opener;
  }, [routeIdentity, updateContext]);
  const backToInventory = useCallback(() => {
    setSelectedLicense(null);
    setSelectedRecord(null);
    updateContext({ licenseId: null });
    window.setTimeout(() => openerRef.current?.focus(), 0);
  }, [updateContext]);
  const evaluateLicense = useCallback((license: LicenseRecord) => {
    // No provider evaluation route has passed the capture gate yet. Keep the
    // result ephemeral and explicit so the UI cannot imply that cached uptime
    // is a proxy verdict.
    setEvaluationByLicense(current => ({
      ...current,
      [license.id]: {
        status: "unavailable",
        detail: "Lease evaluation is unavailable until NodeHub verifies the provider route and privacy contract. No holder data was requested or stored.",
      },
    }));
  }, []);
  const goToLicense = useCallback((license: LicenseRecord | null) => { if (license) openLicense(license); }, [openLicense]);
  const goPrevious = useCallback(() => goToLicense(navigation.previous), [goToLicense, navigation.previous]);
  const goNext = useCallback(() => goToLicense(navigation.next), [goToLicense, navigation.next]);
  const rememberVisibleRows = useCallback((nextRows: LicenseRecord[]) => {
    setNavigationRows(current => {
      if (current && current.length === nextRows.length && current.every((row, index) => row.id === nextRows[index]?.id)) return current;
      return nextRows;
    });
  }, []);
  // A confirmed alias write is the one catalog change the operator makes from
  // this page, so the cached snapshot is dropped instead of being served for the
  // rest of its seven days.
  const rememberAlias = (licenseId: string, alias: string) => {
    setVerifiedAliases(previous => ({ ...previous, [licenseId]: alias }));
    if (historyContext?.identity && historyContext.identity !== "signed-out") invalidateLicenseInventory(historyContext.identity);
  };
  return <div className="license-route">
    <div hidden={Boolean(selected)} aria-hidden={selected ? true : undefined}>
      <LazyLicenseInventory snapshot={snapshot} snapshotStatus={snapshotStatus} onRefreshInventory={onRefreshInventory} scan={scan} scanDisabled={scanDisabled} dayRewards={dayRewards} identity={historyContext?.identity} verifiedAliases={verifiedAliases} initialSelectedIds={initialSelectedIds} onPrepareDistribution={onPrepareDistribution} onOpen={openLicense} onVisibleRowsChange={rememberVisibleRows} workingState={workingState} onWorkingStateChange={onWorkingStateChange} />
    </div>
    {selected && <LazyLicenseDetail key={selected.id} license={selected} onBack={backToInventory} historyContext={historyContext} inventoryPage={selected.sourcePage ?? 1} onAliasSaved={(alias: string) => rememberAlias(selected.id, alias)} position={navigation.position} total={navigation.total} onPrevious={navigation.previous ? goPrevious : undefined} onNext={navigation.next ? goNext : undefined} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} performance={selectedPerformance} groups={selectedPerformance?.groups} masked={masked} evaluation={evaluationByLicense[selected.id]} onEvaluate={evaluateLicense} />}
  </div>;
}
function Nodes({ historyContext, scan }: { historyContext?: HistoryContext; scan?: import("./lib/fleet-scan-resource").FleetScanResource }) {
  return <NodesWorkspace scan={scan} historyContext={historyContext} />;
}
function BridgeRequestsTable({ requests, unavailable, empty }: { requests: BridgeOverview["requests"]; unavailable: boolean; empty: string }) {
  if (unavailable || !requests.length) return <p className="py-10 text-center text-sm text-[var(--text-muted)]">{unavailable ? "These records are temporarily unavailable. Refresh to try again." : empty}</p>;
  return <div className="table-scroll data-table bridge-table">
    <Table aria-label="Bridge activity"><TableHeader><TableRow>{["Created / request", "Route", "Asset", "Licenses", "Status"].map(header => <TableHead key={header} scope="col">{header}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{requests.map((request, index) => <TableRow key={request.requestId ?? index}>
        <TableCell className="tabular-nums bridge-cell-created"><RecordDetails label={dateLabel(request.createdAt)} fields={[["Request ID", request.requestId], ["Created (UTC)", formatTimestampUtc(request.createdAt)], ["Asset kind", request.assetKind], ["Amount owed", formatWei(request.amountOwedWei)]]} /></TableCell>
        <TableCell className="tabular-nums bridge-cell-route" data-label="Route">{chainRoute(request.srcChainId, request.dstChainId)}</TableCell>
        <TableCell className="tabular-nums bridge-cell-asset" data-label="Asset">{request.assetKind ?? "Not reported"}</TableCell>
        <TableCell className="tabular-nums bridge-cell-licenses" data-label="Licenses">{request.licenseCount}</TableCell>
        <TableCell className="tabular-nums bridge-cell-status"><Badge variant={String(request.status ?? "").toLocaleLowerCase().includes("complete") ? "success" : "info"}>{titleCaseStatus(request.status)}</Badge></TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}
function Bridge({ data }: { data: BridgeOverview }) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const statuses = useMemo(() => Array.from(new Set(data.requests.map(request => request.status ?? "Not reported"))).sort(), [data.requests]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleRequests = useMemo(() => data.requests.filter(request => {
    const values = [request.requestId, request.status, request.assetKind, request.srcChainId, request.dstChainId].map(value => String(value ?? "").toLocaleLowerCase());
    return (statusFilter === "all" || request.status === statusFilter) && (!normalizedQuery || values.some(value => value.includes(normalizedQuery)));
  }), [data.requests, normalizedQuery, statusFilter]);
  const exportRequests = () => downloadCsv("nodehub-bridge-activity.csv", ["request_id", "created_at", "status", "asset_kind", "license_count", "source_chain_id", "destination_chain_id", "amount_owed_wei"], visibleRequests.map(request => [request.requestId, request.createdAt, request.status, request.assetKind, request.licenseCount, request.srcChainId, request.dstChainId, request.amountOwedWei ?? ""]));
  return <div className="space-y-5"><p className="bridge-readonly">Read-only. NodeHub shows bridge requests and networks; transfers are created in Unetwork.</p><MetricStrip label="Bridge summary" items={[
    { label: "Supported chains", value: count(data.configuredChainCount) },
    { label: "Assets in transit", value: count(data.transitAssetCount) },
    { label: "Bridge requests", value: count(data.requestCount) },
  ]} /><Card className="table-panel"><CardHeader className="gap-3"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><CardTitle>Bridge activity</CardTitle><p className="panel-note mt-1">Transfer requests for this account.</p></div><Button variant="outline" size="sm" className="shrink-0" disabled={visibleRequests.length === 0} onClick={exportRequests}><Download size={14} aria-hidden="true" />Export CSV</Button></div><div className="command-bar bridge-toolbar mb-0"><label className="chart-control-label bridge-search"><span>Search requests</span><Input aria-label="Search bridge requests" name="bridge-search" autoComplete="off" type="search" placeholder="Search request, asset, or chain" value={query} onChange={event => setQuery(event.target.value)} /></label><label className="chart-control-label"><span>Status</span><select aria-label="Filter bridge requests by status" className="ui-select" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="all">All statuses</option>{statuses.map(status => <option key={status} value={status}>{titleCaseStatus(status)}</option>)}</select></label></div></CardHeader><CardContent><p className="panel-note mb-3">{visibleRequests.length} of {data.requests.length} requests</p><BridgeRequestsTable requests={visibleRequests} unavailable={data.requestCount == null} empty={data.requestCount == null ? "Bridge history is unavailable." : data.requests.length ? "No bridge requests match these filters." : "No bridge requests returned."} /></CardContent></Card>
    <Card className="table-panel"><CardHeader><CardTitle>Bridge networks</CardTitle></CardHeader><CardContent className="pt-4">{data.chains?.length ? <ul className="group-summary-list" aria-label="Bridge networks">{data.chains.map(chain => <li key={String(chain.chainId) + chain.name}><strong>{chain.name || chainIdLabel(chain.chainId)}</strong><span>{chainIdLabel(chain.chainId)} · {chain.claimRequired ? "Claim required" : "No claim reported"}</span><span className="break-all font-mono">{chain.bridgeAddress}</span></li>)}</ul> : <p className="panel-note">Bridge network configuration is unavailable.</p>}{data.quote && <section className="group-summary-estimate" aria-label="Latest bridge estimate"><h3>Latest bridge estimate</h3><dl className="account-facts account-facts-3"><div><dt>Destination chain</dt><dd>{hasChainId(data.quote.dstChainId) ? data.quote.dstChainId : "Unavailable"}</dd></div><div><dt>Estimated owed</dt><dd>{formatWei(data.quote.estimatedOwedWei)}</dd></div><div><dt>Sampled</dt><dd>{dateLabel(data.quote.sampledAt)}</dd></div></dl></section>}</CardContent></Card></div>;
}
function Account({ data, settings, identity, onUnauthorized, lunaSettingsAvailable = false, communityAvailable = false, demo = false, missing = [], accent = "#0b8f4e", onAccentColorChange = () => {}, onAccentColorReset = () => {}, onSaved = () => {}, session, onSignOut, signOutBusy = false }: { data: AccountStatus; settings: boolean; session?: AccountSession; onSignOut?: () => void; signOutBusy?: boolean; identity: string; onUnauthorized: () => void; lunaSettingsAvailable?: boolean; communityAvailable?: boolean; demo?: boolean; missing?: string[]; accent?: string; onAccentColorChange?: (value: string) => void; onAccentColorReset?: () => void; onSaved?: () => void }) {
  if (settings) return <div className="space-y-5">{communityAvailable && <p className="state-callout p-4 text-sm">Community cadence, quiet hours, recipient protections and owner reviews are in <a className="underline" href="#/community-manager">Community Manager</a>.</p>}<LazySettingsWorkspace key={"settings:" + identity} data={data} missing={missing} demo={demo} accent={accent} onAccentColorChange={onAccentColorChange} onAccentColorReset={onAccentColorReset} onSaved={onSaved} onUnauthorized={onUnauthorized} />{lunaSettingsAvailable && <LazyLunaSettings key={"luna:" + identity} demo={demo} onUnauthorized={onUnauthorized} />}<LazyAutomationWorkspace key={"automation:" + identity} identity={identity} demo={demo} /></div>;
  return <Card className="account-columns-panel"><CardContent className="account-columns">
    <SessionSection session={session} onSignOut={onSignOut} busy={signOutBusy} />
    <section aria-labelledby="security-identity"><h2 id="security-identity" className="ui-panel-title">Identity verification</h2>
      {missing.includes("kyc.status") ? <p className="panel-note mt-3">Verification status is temporarily unavailable.</p> : <>
        <p className="account-figure">{titleCaseStatus(data.kyc?.status, "No verification status returned")}</p>
        {data.kyc?.verifiedAt ? <p className="panel-note mt-2">Last verified: {dateLabel(data.kyc.verifiedAt)}</p> : <p className="panel-note mt-2">Verification date was not returned.</p>}
      </>}
      {!missing.includes("messaging.conversations") && data.messaging?.unreadCount != null && <p className="panel-note mt-4">{count(data.messaging.unreadCount)} unread {data.messaging.unreadCount === 1 ? "message" : "messages"} across the account. <a className="underline" href="#/messages">Open Messages</a></p>}
    </section>
  </CardContent></Card>;
}
function SessionSection({ session, onSignOut, busy }: { session?: AccountSession; onSignOut?: () => void; busy: boolean }) {
  const [copied, setCopied] = useState(false);
  const demo = session?.demo === true;
  const address = session?.walletAddress ?? null;
  const expires = session?.expiresAt && Number.isFinite(Date.parse(session.expiresAt)) ? formatTimestampUtc(session.expiresAt) + " UTC" : null;
  const provider = session?.providerSession?.status;
  const copy = async () => {
    if (!address) return;
    try { await navigator.clipboard.writeText(address); setCopied(true); window.setTimeout(() => setCopied(false), 2500); } catch { setCopied(false); }
  };
  return <section aria-labelledby="security-session"><h2 id="security-session" className="ui-panel-title">Session</h2>
    <dl className="account-facts account-facts-1 mt-3">
      <div><dt>Wallet</dt><dd>{demo ? "Demo wallet" : address ? <span className="security-wallet"><span className="font-mono" title={address}>{shortAddress(address)}</span><Button type="button" variant="outline" size="sm" onClick={() => void copy()} aria-label="Copy full wallet address">{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? "Copied" : "Copy"}</Button></span> : "Not available"}</dd></div>
      <div><dt>Session</dt><dd>{demo ? "Demo session with synthetic data" : "Signed in with your wallet through Unetwork"}</dd></div>
      {!demo && provider && <div><dt>Unetwork connection</dt><dd>{provider === "connected" ? "Connected" : "Reconnect required"}</dd></div>}
      {expires && <div><dt>Session expires</dt><dd>{expires}</dd></div>}
    </dl>
    <span className="sr-only" role="status" aria-live="polite">{copied ? "Wallet address copied to clipboard" : ""}</span>
    {onSignOut && <Button type="button" variant="outline" size="sm" className="mt-4" onClick={onSignOut} disabled={busy}><LogOut size={14} aria-hidden="true" />{demo ? "Exit demo" : "Sign out"}</Button>}
  </section>;
}

function Pagination({ label, page, info, loading, onChange }: { label: string; page: number; info?: PageInfo; loading: boolean; onChange: (page: number) => void }) {
  return <nav aria-label={label + " pagination"} className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]">
    <span aria-live="polite">Page {page}{info?.totalCount != null ? " · " + count(info.totalCount) + " total" : ""}</span>
    <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => onChange(page - 1)}>Previous</Button>
      <Button variant="outline" size="sm" disabled={loading || !info?.nextPage || info.unavailable} onClick={() => { if (info?.nextPage) onChange(info.nextPage); }}>Next</Button>
    </div>
  </nav>;
}

const RECORD_TABS = [
  { kind: "withdrawals", label: "Withdrawals" },
  { kind: "allocations", label: "Allocations" },
] as const;
type RecordKind = typeof RECORD_TABS[number]["kind"];

// Provider records are UTC evidence. A calendar-day value is rendered as a UTC
// day; a timestamp is rendered in UTC instead of the browser's local zone, so
// the displayed day cannot drift away from what the provider reported.
const utcRecordTime = (value?: string | null) => value != null && /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateLabel(value) : formatTimestampUtc(value);

function History({ identity, revision, onUnauthorized }: { identity: string; revision: number; onUnauthorized: () => void }) {
  const [kind, setKind] = useState<RecordKind>("withdrawals");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const loader = useCallback((signal?: AbortSignal) => kind === "withdrawals" ? getRewardsWithdrawals(page, undefined, signal) : getRewardsAllocations(page, undefined, signal), [kind, page]);
  const history = useResource<RewardsHistory>(true, loader, identity + ":" + kind + ":" + page, revision + retry, onUnauthorized);
  const withdrawals = history.data?.withdrawals ?? [];
  const allocations = history.data?.allocations ?? [];
  const rowCount = kind === "withdrawals" ? withdrawals.length : allocations.length;
  const unavailable = history.missing.includes(kind === "withdrawals" ? "rewards.withdrawals" : "rewards.allocations");
  // The resource hands back an empty placeholder for the frame between a tab or
  // page change and its first publish, so that frame reads as loading, never as
  // an empty page of records.
  const loadingPage = !history.error && !history.refreshError && history.data === null;
  const openTab = (next: RecordKind) => { setKind(next); setPage(1); };
  const focusTab = (index: number) => {
    const target = (index + RECORD_TABS.length) % RECORD_TABS.length;
    tabs.current[target]?.focus();
    if (RECORD_TABS[target].kind !== kind) openTab(RECORD_TABS[target].kind);
  };
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); focusTab(index + 1); }
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); focusTab(index - 1); }
    else if (event.key === "Home") { event.preventDefault(); focusTab(0); }
    else if (event.key === "End") { event.preventDefault(); focusTab(RECORD_TABS.length - 1); }
  };
  const exportPage = () => {
    const suffix = page > 1 ? "-page-" + page : "";
    if (kind === "withdrawals") downloadCsv("nodehub-withdrawals" + suffix + ".csv", ["created_utc", "amount_micros", "source", "status"], withdrawals.map(row => [row.date, row.amountMicros, row.source, row.status]));
    else downloadCsv("nodehub-reward-allocations" + suffix + ".csv", ["created_utc", "type", "amount_micros", "available_utc", "completed_utc"], allocations.map(row => [row.createdAt, row.type, row.amountMicros, row.availableAt ?? "", row.completedAt ?? ""]));
  };
  const readAt = history.updatedAt && Number.isFinite(Date.parse(history.updatedAt)) ? formatTimestampUtc(history.updatedAt) : null;
  const statusNote = unavailable ? "These records are unavailable right now."
    : history.refreshError ? "The latest refresh failed. The last loaded page stays visible."
    : history.loading && history.data !== null ? "Refreshing this page. The last loaded rows stay visible."
    : history.partial ? "Some records on this page are temporarily unavailable."
    : null;
  return <section className="mt-6" aria-label="Reward records">
    <div className="workspace-tabs" role="tablist" aria-label="Reward record type">{RECORD_TABS.map((tab, index) => <button key={tab.kind} ref={node => { tabs.current[index] = node; }} type="button" role="tab" id={"reward-records-tab-" + tab.kind} aria-selected={kind === tab.kind} aria-controls="reward-records-panel" tabIndex={kind === tab.kind ? 0 : -1} onClick={() => openTab(tab.kind)} onKeyDown={event => onTabKeyDown(event, index)}>{tab.label}</button>)}</div>
    <div id="reward-records-panel" role="tabpanel" aria-labelledby={"reward-records-tab-" + kind} tabIndex={0} className="mt-4">
      <Card className="table-panel"><CardHeader className="flex flex-wrap flex-row items-start justify-between gap-3"><div><CardTitle>{kind === "withdrawals" ? "Withdrawal history" : "Reward allocations"}</CardTitle><p className="panel-note mt-1">Times in UTC. Export covers the rows on this page.</p>{statusNote && <p role="status" className="panel-note mt-1">{statusNote}</p>}</div><Button variant="outline" size="sm" disabled={unavailable || loadingPage || rowCount === 0} onClick={exportPage}><Download size={14} aria-hidden="true" />Export page CSV</Button></CardHeader><CardContent>
        {history.error && !history.data
          ? <div role="alert" className="state-callout p-4 text-sm"><p>{history.error}</p><Button className="mt-3" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Retry {kind}</Button></div>
          : loadingPage
            ? <p role="status" className="py-10 text-center text-sm text-[var(--text-muted)]">Loading {kind}…</p>
            : kind === "withdrawals"
              ? <DataTable label="Withdrawal history" unavailable={unavailable} headers={["Created (UTC)", "Rewards", "Source", "Status"]} rows={withdrawals.map(row => [utcRecordTime(row.date), reward(row.amountMicros), row.source, <Badge variant={row.status === "Completed" ? "success" : row.status === "Failed" ? "warning" : "info"}>{row.status}</Badge>])} empty="No withdrawals on this page." />
              : <DataTable label="Reward allocations" unavailable={unavailable} headers={["Created (UTC)", "Type", "Rewards", "Available (UTC)", "Completed (UTC)"]} rows={allocations.map(row => [utcRecordTime(row.createdAt), row.type, reward(row.amountMicros), utcRecordTime(row.availableAt), utcRecordTime(row.completedAt)])} empty="No reward allocations on this page." />}
        {/* The load line renders only with a returned page, so a failed or
            in-flight read is never described as an empty record set. */}
        {history.data && <p className="panel-note mt-3">{count(rowCount)} {rowCount === 1 ? "row" : "rows"}{readAt ? " · updated " + readAt + " UTC" : ""}</p>}
      </CardContent></Card>
    </div>
    <Pagination label="Reward records" page={page} info={history.data?.pagination} loading={history.loading} onChange={setPage} />
  </section>;
}

// The demo session has no billing account or License Pass store, so those
// reads are not warmed there. A live session warms every entry read.
const DEMO_SKIPPED_READS: ReadonlySet<string> = new Set(["/api/license-pass/passes", "/api/billing/status", "/api/billing/invoices"]);

export function App() {
  const active = useDashboardPage();
  const insightsState = parseInsightsState();
  const { wallet, connect, cancelConnection, refreshWallet } = useWallet();
  const [session, setSession] = useState<AccountSession>(signedOutSession);
  const [rememberDevice, setRememberDevice] = useState(false);
  const [checking, setChecking] = useState(true), [signing, setSigning] = useState(false), [authError, setAuthError] = useState<string | null>(null), [revision, setRevision] = useState(0), [taskLoading, setTaskLoading] = useState(false);
  const signInController = useRef<AbortController | null>(null), signInAttempt = useRef(0);
  const authenticated = session.authenticated && (session.demo || ((!wallet.address || session.walletAddress?.toLowerCase() === wallet.address.toLowerCase()) && (!wallet.chainId || wallet.chainId === session.chainId)));
  const [authErrorCode, setAuthErrorCode] = useState<string | null>(null);
  const walletActionError = authErrorCode === "WALLET_REQUEST_TIMEOUT" || authErrorCode === "WALLET_SIGNATURE_REJECTED";
  const connection = connectionPresentation({ authenticated, demo: session.demo === true, walletReady: wallet.status === "connected", walletAvailable: wallet.status !== "unsupported", walletError: wallet.status === "error" || walletActionError, checking: checking || wallet.status === "checking", busy: signing, errorCode: authErrorCode });
  const identity = session.walletAddress ?? "signed-out";
  const licensesActive = authenticated && active === "Licenses";
  // Licenses and License Pass read the same complete account catalog, so the
  // snapshot hook stays enabled across both routes instead of being rebuilt.
  const inventoryActive = authenticated;
  const pendingRewardsActive = authenticated;
  const pendingRewardsReady = useDeferredRouteRead(pendingRewardsActive);
  const theme = useTheme(identity);
  // The distribution handoff is account-scoped app state. Keying it on the
  // session, not only the address, means a sign-out, a session expiry, or a
  // re-login of the same wallet starts empty instead of resurrecting the
  // previous session's selection. It intentionally does not survive a reload.
  const sessionKey = `${session.authenticated ? (session.demo ? "demo" : "live") : "out"}:${identity}:${session.chainId ?? ""}`;
  const [searchSelection, setSearchSelection] = useState<{ sessionKey: string; revision: number; match: LicenseSearchMatch } | null>(null);
  const [handoffState, setHandoffState] = useState<DistributionHandoff>(() => ({ identity, sessionKey, licenseIds: [] }));
  const [licenseWorkingState, setLicenseWorkingState] = useState<import("./components/license-inventory").LicenseInventoryWorkingState>(() => {
    const view = parseLicenseViewState();
    return { query: view.query, sortBy: view.sortBy, sortDirection: view.sortDirection, selectedIds: [], rewardWindow: "24h", rewardShareView: "uno" };
  });
  // `handoff` is derived, so even before the reset effect commits, a handoff
  // from another identity or session is resolved as empty rather than presented
  // against the signed-in catalog.
  const handoff = handoffState.identity === identity && handoffState.sessionKey === sessionKey ? handoffState : { identity, sessionKey, licenseIds: [] };
  // License Pass reports its own local selection here, so additions and clears
  // made there survive going back to Licenses and returning.
  const updateHandoffSelection = useCallback((licenseIds: string[]) => {
    setHandoffState({ identity, sessionKey, licenseIds: Array.from(new Set(licenseIds)) });
    setLicenseWorkingState(current => ({ ...current, selectedIds: Array.from(new Set(licenseIds)) }));
  }, [identity, sessionKey]);
  const prepareDistribution = useCallback((licenseIds: string[]) => {
    updateHandoffSelection(licenseIds);
    navigateWorkspace("#/license-pass");
  }, [updateHandoffSelection]);
  const removeHandoffLicense = useCallback((licenseId: string) => {
    setHandoffState(current => ({ identity, sessionKey, licenseIds: (current.identity === identity && current.sessionKey === sessionKey ? current.licenseIds : []).filter(id => id !== licenseId) }));
    setLicenseWorkingState(current => ({ ...current, selectedIds: current.selectedIds.filter(id => id !== licenseId) }));
  }, [identity, sessionKey]);
  // Drop the stored selection as soon as the session changes, so nothing lingers
  // in memory behind the derived value above.
  useEffect(() => {
    setHandoffState(current => current.identity === identity && current.sessionKey === sessionKey ? current : { identity, sessionKey, licenseIds: [] });
  }, [identity, sessionKey]);
  useLayoutEffect(() => {
    setSessionReadScope(authenticated ? sessionKey : null);
    return () => setSessionReadScope(null);
  }, [authenticated, sessionKey]);
  const previousSessionKey = useRef(sessionKey);
  useEffect(() => {
    if (previousSessionKey.current !== sessionKey) {
      clearMessageInboxCache();
      clearResourceCache(previousSessionKey.current);
      setSearchSelection(null);
      previousSessionKey.current = sessionKey;
    }
  }, [sessionKey]);
  const expireSession = useCallback(() => {
    setRememberDevice(false);
    if (identity !== "signed-out") invalidateLicenseInventory(identity);
    clearMessageInboxCache();
    clearResourceCache(sessionKey);
    clearSessionReads();
    setSession(signedOutSession);
    setAuthErrorCode(null);
    setAuthError("Your account session has ended. Sign in to Unetwork again to reload your data.");
  }, [identity, sessionKey]);
  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    const stopTasks = warmTasks(identity, sessionKey, expireSession);
    const stopInbox = warmMessageInbox(sessionKey, expireSession);
    void warmWorkspaceReads(controller.signal, expireSession, session.communityAvailable === true && session.demo !== true, session.demo === true ? DEMO_SKIPPED_READS : undefined);
    // Module downloads start after the entry render and are shared with lazy().
    const timer = setTimeout(() => { for (const load of workspaceLoaders) void load().catch(() => {}); }, 0);
    return () => { clearTimeout(timer); controller.abort(); stopTasks(); stopInbox(); };
  }, [authenticated, identity, sessionKey, expireSession, session.communityAvailable, session.demo, revision]);
  const layouts = useDashboardLayouts(sessionKey, Boolean(session.demo), authenticated, expireSession);
  const [earningCounts, setEarningCounts] = useState<EarningLicenseCounts | null>(null);
  const pendingLicenseRewardsLoader = useCallback((signal?: AbortSignal) => getLicensePendingRewards(undefined, signal), []);
  const nodeLoader = useCallback((signal?: AbortSignal) => getStatisticsOverview(1, undefined, signal), []);
  useEffect(() => {
    setEarningCounts(null);
    const view = parseLicenseViewState();
    setLicenseWorkingState({ query: view.query, sortBy: view.sortBy, sortDirection: view.sortDirection, selectedIds: [], rewardWindow: "24h", rewardShareView: "uno" });
  }, [sessionKey]);
  const updateLicenseWorkingState = useCallback((patch: Partial<import("./components/license-inventory").LicenseInventoryWorkingState>) => {
    setLicenseWorkingState(current => {
      const next = { ...current, ...patch };
      replaceLicenseViewState({ query: next.query, sortBy: next.sortBy, sortDirection: next.sortDirection });
      return next;
    });
  }, []);
  const navigateFromSearch = useCallback((href: string, match?: LicenseSearchMatch) => {
    if (document.querySelector("[data-unsaved-changes]") && !window.confirm("You have unsaved changes on this page. Leave and discard them?")) return;
    setSearchSelection(match ? { sessionKey, revision, match } : null);
    if (href === "#/licenses?status=flagged") {
      setLicenseWorkingState(current => ({ ...current, query: "" }));
      replaceLicenseViewState({ query: "", detailTab: null });
    } else if (href.startsWith("#/licenses")) {
      replaceLicenseViewState({ detailTab: null });
    }
    navigateWorkspace(match ? carryLicenseStatusFilters(href) : href);
  }, [revision, sessionKey]);
  const summary = useResource(authenticated, loadSummary, identity, revision, expireSession, { cacheKey: `summary:${identity}`, scopeKey: sessionKey });
  const pendingLicenseRewards = useResource(pendingRewardsReady, pendingLicenseRewardsLoader, identity + ":license-pending-rewards", revision, expireSession, { cacheKey: `pending-rewards:${identity}`, scopeKey: sessionKey });
  // One account-scoped scan is shared by Licenses, Nodes, Insights, and Trends.
  // Licenses requests it after the complete catalog is ready; other routes can
  // still ask for it explicitly. Keeping it above route changes retains results.
  const fleet = useFleetPerformanceScan(authenticated ? identity : "signed-out", revision, expireSession);
  // Once requested, retain the account's catalog resource across navigation so
  // leaving Licenses does not suspend a build until the operator comes back.
  const [inventoryOwner, setInventoryOwner] = useState<string | null>(null);
  useEffect(() => {
    if (inventoryActive) setInventoryOwner(identity);
    else if (!authenticated) setInventoryOwner(null);
  }, [authenticated, identity, inventoryActive]);
  const inventory = useLicenseInventorySnapshot({ identity, enabled: inventoryActive || (authenticated && inventoryOwner === identity), onUnauthorized: expireSession });
  // Shared workspace entry data stays mounted and warm across navigation.
  const nodes = useResource(authenticated, nodeLoader, identity + ":nodes:1", revision, expireSession, { cacheKey: `nodes:${identity}:1`, scopeKey: sessionKey });
  const bridge = useResource(authenticated, loadBridge, identity, revision, expireSession, { cacheKey: `bridge:${identity}`, scopeKey: sessionKey });
  const account = useResource(authenticated, loadAccount, identity, revision, expireSession, { cacheKey: `account:${identity}`, scopeKey: sessionKey });
  // The bridge reference is only needed to decorate the signed-out wallet
  // card. Avoid starting it during an already-authenticated dashboard load.
  const publicConfig = useResource(!authenticated && !checking, loadPublicConfig, "public", revision, undefined, { cacheKey: "public:config", scopeKey: "public" });
  useEffect(() => { let mounted = true; getAccountSession().then(s => { if (mounted) setSession(s); }).catch(error => { if (!mounted) return; setAuthErrorCode(error instanceof SignInError ? error.code : null); setAuthError(error instanceof SignInError ? error.message : "NodeHub could not check the account session. Refresh and try again."); }).finally(() => { if (mounted) setChecking(false); }); return () => { mounted = false; }; }, []);
  useEffect(() => {
    if (session.authenticated && !session.demo && ((wallet.address && wallet.address.toLowerCase() !== session.walletAddress?.toLowerCase()) || (wallet.chainId && wallet.chainId !== session.chainId))) {
      if (identity !== "signed-out") invalidateLicenseInventory(identity);
      clearMessageInboxCache();
      clearResourceCache(sessionKey);
      clearSessionReads();
      setSession(signedOutSession); void signOut().catch(() => {});
    }
  }, [identity, sessionKey, wallet.address, wallet.chainId, session.walletAddress, session.chainId, session.authenticated, session.demo]);
  const enterDemo = async () => {
    if (signing || checking) return;
    setSigning(true); setAuthError(null); setAuthErrorCode(null);
    try {
      const demoSession = await startDemoSession();
      setSession(demoSession); setRevision(v => v + 1);
    } catch (error) {
      setAuthError(error instanceof SignInError ? error.message : "Demo mode could not be started. Refresh and try again.");
    } finally {
      setSigning(false);
    }
  };
  const login = async () => {
    if (signing) return;
    const attempt = ++signInAttempt.current;
    const controller = new AbortController(); signInController.current = controller;
    setSigning(true); setAuthError(null); setAuthErrorCode(null);
    try {
      const connected = wallet.status === "connected" ? wallet : await connect(controller.signal);
      if (connected.status !== "connected") throw new Error(connected.message ?? "Wallet connection was cancelled.");
      const s = await signIn(connected, controller.signal, rememberDevice);
      if (controller.signal.aborted || signInAttempt.current !== attempt) return;
      setSession(s); setRevision(v => v + 1);
    } catch (error) {
      if (signInAttempt.current !== attempt) return;
      if (error instanceof SignInError && error.code === "SIGN_IN_CANCELLED") void signOut().catch(() => {});
      setAuthErrorCode(error instanceof SignInError ? error.code : null); setAuthError(error instanceof SignInError ? error.message : "The wallet request was not completed. Please try again.");
    } finally {
      if (signInAttempt.current === attempt) { signInController.current = null; setSigning(false); }
    }
  };
  const cancelLogin = () => { if (!signing) return; signInAttempt.current += 1; signInController.current?.abort(); signInController.current = null; cancelConnection(); setSigning(false); setAuthErrorCode("SIGN_IN_CANCELLED"); setAuthError("Sign-in cancelled. You are still signed out."); void signOut().catch(() => {}); };
  const logout = async () => {
    setRememberDevice(false);
    setSigning(true); setAuthError(null); setAuthErrorCode(null);
    try {
      if (session.demo) {
        await endDemoSession();
        if (identity !== "signed-out") invalidateLicenseInventory(identity);
        clearMessageInboxCache();
        clearResourceCache(sessionKey);
        clearSessionReads();
        setSession(signedOutSession);
        setRevision(v => v + 1);
        return;
      }
      const r = await signOut();
      if (identity !== "signed-out") invalidateLicenseInventory(identity);
      clearMessageInboxCache();
      clearResourceCache(sessionKey);
      clearSessionReads();
      setSession(signedOutSession);
      if (!r.upstreamRevoked) setAuthError("You are signed out of NodeHub. Unetwork’s session revocation could not be confirmed.");
    }
    catch { setAuthError("Sign-out could not be completed. Please try again."); }
    finally { setSigning(false); }
  };
  const refresh = useCallback(async () => {
    clearSessionReads();
    clearResourceCache();
    await refreshWallet();
    try {
      const next = await getAccountSession();
      setSession(next);
      // The check itself succeeded, so an earlier failure banner is stale. That
      // is true for a signed-out answer too, and gating this on `authenticated`
      // is what left "took too long to respond" on screen after a signed-out
      // account had already been answered: the service replied, so nothing on
      // screen still described a timeout.
      setAuthErrorCode(null);
      setAuthError(null);
      setRevision(v => v + 1);
    }
    catch (error) { setAuthErrorCode(error instanceof SignInError ? error.code : null); setAuthError(error instanceof SignInError ? error.message : "NodeHub could not check the account session. Refresh and try again."); throw error; }
  }, [refreshWallet]);
  const loading = active === "Tasks" ? taskLoading : active === "Bridge" ? bridge.loading : ["Security", "Settings", "License Pass"].includes(active) ? account.loading : active === "Licenses" ? inventory.resource?.loading === true : summary.loading;
  return <DashboardShell communityAvailable={authenticated && (session.communityAvailable === true || session.demo === true)} active={active} connection={connection} walletLabel={session.demo ? "Demo wallet · Local chain" : wallet.address ? "Wallet · " + shortAddress(wallet.address) + " · Chain " + (wallet.chainId ?? "—") : wallet.status === "unsupported" ? "Use a wallet-enabled browser" : "Coinbase Wallet or another browser wallet"} authenticated={authenticated} busy={signing} loading={loading} onLogout={logout} onConnect={login} demoMode={Boolean(session.demo)} theme={theme.theme} onToggleTheme={theme.toggle} onRefresh={refresh} search={authenticated ? <Suspense fallback={null}><LazyWorkspaceSearch key={sessionKey} identity={identity} revision={revision} communityAvailable={session.communityAvailable === true || session.demo === true} onUnauthorized={expireSession} onNavigate={navigateFromSearch} /></Suspense> : undefined}>
    {authError && connection.phase !== "blocked" && <div role="alert" className="state-callout mb-5 p-5 text-sm leading-6">{authError}</div>}
    {authenticated && !session.demo && session.providerSession?.status === "reconnect_required" && <div role="alert" className="state-callout mb-5 p-5 text-sm leading-6"><strong>Reconnect Unetwork.</strong> The provider rejected a session refresh, so live reads and automation are paused. Sign out and sign in again with your wallet to restore the connection.{session.providerSession.reconnectReason ? ` (${session.providerSession.reconnectReason})` : ""}<div className="mt-3"><Button type="button" variant="outline" size="sm" onClick={logout} disabled={signing}><LogOut size={14} aria-hidden="true" />Sign out</Button></div></div>}
    {checking ? <p className="text-sm text-[var(--text-muted)]">Checking your account session…</p> : !authenticated ? <ConnectAccountCard state={connection} walletMessage={walletActionError ? authError : wallet.message} onSignIn={login} rememberDevice={rememberDevice} onRememberDeviceChange={setRememberDevice} onEnterDemo={enterDemo} onCancel={cancelLogin} chains={publicConfig.data?.chains} /> : <DailyAllocationsProvider key={"account-content:" + identity} identity={identity} revision={revision} onUnauthorized={expireSession} enabled={authenticated}><Suspense fallback={<WorkspaceLoading />}>
      {active === "Account" ? <LazyAccountPlanSummary session={session} /> : active === "Billing" ? <LazyBillingWorkspace key={sessionKey} session={session} onUnauthorized={expireSession} /> : ["Overview", "Rewards"].includes(active) ? <>
        <Surface value={summary} onRetry={refresh} loadingFallback={active === "Overview" ? <OverviewLoading /> : undefined}>{(data, missing) => active === "Overview" ? <LazyOverview key={sessionKey} layouts={layouts} identity={identity} scopeKey={sessionKey} revision={revision} onUnauthorized={expireSession} fleet={fleet} data={data} missing={missing} demo={session.demo === true} statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} statisticsError={nodes.error} statisticsRefreshError={nodes.refreshError} dataUpdatedAt={summary.updatedAt} statisticsUpdatedAt={nodes.updatedAt} onRetry={refresh} /> : <Rewards data={data} missing={missing} />}</Surface>
        {active === "Rewards" && <History key={identity} identity={identity} revision={revision} onUnauthorized={expireSession} />}
      </> : active === "Licenses" ? <Licenses searchMatch={searchSelection?.sessionKey === sessionKey && searchSelection.revision === revision ? searchSelection.match : undefined} snapshot={inventory.resource} snapshotStatus={licenseInventoryStatus(licensesActive, inventory.resource)} onRefreshInventory={inventory.refresh} scan={fleet} scanDisabled={false} pendingRewards={pendingLicenseRewards.data && !pendingLicenseRewards.error && !pendingLicenseRewards.partial ? pendingLicenseRewards.data : undefined} pendingRewardsUnavailable={pendingLicenseRewards.error != null || pendingLicenseRewards.partial || pendingLicenseRewards.missing.length > 0} initialSelectedIds={handoff.licenseIds} onPrepareDistribution={prepareDistribution} workingState={licenseWorkingState} onWorkingStateChange={updateLicenseWorkingState} historyContext={{ identity, revision, onUnauthorized: expireSession }} />
      : active === "Nodes" ? <Nodes scan={fleet} historyContext={{ identity, revision, onUnauthorized: expireSession }} /> : active === "Trends" ? <>
        <Surface value={summary} onRetry={refresh}>{(summaryData, summaryMissing) => <Surface value={nodes} onRetry={refresh}>{(statisticsData) => <LazyTrends summary={summaryData} summaryMissing={summaryMissing} statistics={statisticsData} scan={fleet} earningCounts={earningCounts} historyContext={{ identity, revision, onUnauthorized: expireSession }} />}</Surface>}</Surface>
      </> : active === "Insights" && insightsState.view === "network" ? <LazyNetworkIncentivesDetail statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} />
      : active === "Insights" && insightsState.view === "reward-review" ? <LazyRewardReviewWorkspace key={identity} identity={identity} demo={session.demo === true} />
      : active === "Insights" ? <Surface value={summary} onRetry={refresh}>{(summaryData, summaryMissing) => <LazyInsightsWorkspace summary={summaryData} summaryMissing={summaryMissing} statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} earningCounts={earningCounts} earningHistory={earningCounts?.history} scan={fleet} identity={identity} revision={revision} onUnauthorized={expireSession} view="overview" />}</Surface>
      : active === "Tasks" ? <LazyTasksWorkspace key={sessionKey} identity={identity} scopeKey={sessionKey} revision={revision} onUnauthorized={expireSession} onLoadingChange={setTaskLoading} />
      : active === "License Pass" ? <LazyDispenserWorkspace snapshot={inventory.resource} snapshotStatus={licenseInventoryStatus(inventoryActive, inventory.resource)} handoff={handoff} onRemoveLicenseId={removeHandoffLicense} terms={account.data?.wallet ?? null} missing={inventory.resource?.missing ?? []} historyContext={{ identity, revision, onUnauthorized: expireSession }} onSelectionChange={updateHandoffSelection} />
      : active === "Community Manager" ? <LazyCommunityManager key={`${sessionKey}:${revision}`} available={session.communityAvailable === true} demo={session.demo === true} onUnauthorized={expireSession} />
      : active === "Messages" ? <LazyMessagesWorkspace communityAvailable={session.communityAvailable === true} missing={[]} scopeKey={sessionKey} historyContext={{ identity, revision, onUnauthorized: expireSession }} />
      : active === "Bridge" ? <Surface value={bridge} onRetry={refresh}>{data => <Bridge data={data} />}</Surface> : <Surface value={account} onRetry={refresh}>{(data, missing) => <Account data={data} missing={missing} onUnauthorized={expireSession} lunaSettingsAvailable={session.lunaSettingsAvailable === true} communityAvailable={session.communityAvailable === true} settings={active === "Settings"} session={session} onSignOut={logout} signOutBusy={signing} identity={identity} demo={session.demo === true} accent={theme.accent} onAccentColorChange={theme.setAccentColor} onAccentColorReset={theme.resetAccent} onSaved={refresh} />}</Surface>}
    </Suspense></DailyAllocationsProvider>}
    {shouldRenderDeferredEarningLicenses(authenticated, active, insightsState.view) && <Suspense fallback={null}><DeferredEarningLicenses key={"earning-licenses:" + identity} identity={identity} revision={revision} onUnauthorized={expireSession} onCountsChange={setEarningCounts} initialCounts={earningCounts} daily={summary.data?.daily ?? null} rewardWindows={summary.data?.rewardWindows} dailyUnavailable={!summary.data || summary.missing.includes("rewards.daily-statistics")} sourceReady={summary.data !== null || summary.error !== null} demo={session.demo === true} /></Suspense>}
  </DashboardShell>;
}
