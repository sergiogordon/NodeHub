import { createElement, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { ArrowRight, Download, LoaderCircle, RefreshCw } from "lucide-react";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { DataTable } from "./components/data-table";
import { MetricStrip } from "./components/metric-strip";
import { formatDate as dateLabel, formatRewardsUsd as reward } from "./lib/reward-format";
import { RewardValuationNote } from "./components/reward-valuation-note";
import { getAccountStatus, getBridgeConfig, getBridgeOverview, getDashboardSummary, getFleetPerformanceScan, getLicensePendingRewards, getLicensesOverview, getStatisticsOverview, getRewardsWithdrawals, getRewardsAllocations, type PageInfo, type RewardsHistory, type ReadEnvelope, type DashboardSummary, type LicensePendingRewards, type StatisticsOverview, type BridgeOverview, type AccountStatus, type EarningLicenseCounts, type LicenseInventorySnapshot, type LicenseRecord } from "./lib/bff-client";
import { getInjectedWalletProvider, initialWalletConnectionState, readWalletConnection, requestWalletConnection, WalletRequestCancelled } from "./lib/wallet";
import { getAccountSession, signIn, signOut, signedOutSession, SignInError, type AccountSession } from "./lib/session";
import { connectionPresentation } from "./lib/connection-state";
import { ConnectAccountCard } from "./components/account-connection";
import { startResourceRead, type Resource } from "./lib/resource-state";
import { useDashboardPage } from "./lib/navigation";
import { DashboardShell } from "./components/dashboard-shell";
import type { HistoryContext } from "./components/license-history";
import { formatUptime } from "./lib/uptime-format";
import type { EarningLicenseSnapshot } from "./lib/earning-license-series";
import { operatorContextHref, useOperatorContext } from "./lib/operator-context";
import { sourceLabel } from "./lib/source-labels";
import { downloadCsv } from "./lib/csv";
import { invalidateLicenseInventory, licenseInventoryStatus, useLicenseDirectorySearch, useLicenseInventorySnapshot, type LicenseInventoryStatus } from "./lib/license-directory-search";
import { LicenseDirectoryPagination } from "./components/license-directory-pagination";
import { useTheme } from "./lib/theme";

// Keep secondary workspaces out of the initial dashboard chunk. The overview
// remains fast to render, while each less-frequent workspace is fetched only
// when the operator opens that route.
type SyncComponentRegistry = Record<string, ComponentType<any>>;

function syncComponent(name: string) {
  const registry = (globalThis as typeof globalThis & { __NODEHUB_SYNC_COMPONENTS__?: SyncComponentRegistry }).__NODEHUB_SYNC_COMPONENTS__;
  return registry?.[name];
}

function adaptiveLazy(name: string, loader: () => Promise<any>): ComponentType<any> {
  const Loaded = lazy(loader) as ComponentType<any>;
  return function AdaptiveComponent(props: any) {
    const Override = syncComponent(name);
    return createElement(Override ?? Loaded, props);
  };
}

const LazyInsightsWorkspace = adaptiveLazy("InsightsWorkspace", () => import("./components/insights-workspace").then(module => ({ default: module.InsightsWorkspace })));
const LazyTasksWorkspace = adaptiveLazy("TasksWorkspace", () => import("./components/tasks-workspace").then(module => ({ default: module.TasksWorkspace })));
const LazyDispenserWorkspace = adaptiveLazy("DispenserWorkspace", () => import("./components/dispenser-workspace").then(module => ({ default: module.DispenserWorkspace })));
const LazyMessagesWorkspace = adaptiveLazy("MessagesWorkspace", () => import("./components/messages-workspace").then(module => ({ default: module.MessagesWorkspace })));
const LazyNetworkIncentivesWorkspace = adaptiveLazy("NetworkIncentivesWorkspace", () => import("./components/network-incentives-workspace").then(module => ({ default: module.NetworkIncentivesWorkspace })));
const LazyTrends = adaptiveLazy("Trends", () => import("./components/trends-workspace").then(module => ({ default: module.Trends })));
const LazyEarningLicenses = adaptiveLazy("EarningLicenses", () => import("./components/earning-licenses").then(module => ({ default: module.EarningLicenses })));
const LazyOverview = adaptiveLazy("Overview", () => import("./components/overview-dashboard").then(module => ({ default: module.Overview })));
const LazyTrend = adaptiveLazy("Trend", () => import("./components/earnings-trend").then(module => ({ default: module.Trend })));
const LazyRewardAnalytics = adaptiveLazy("RewardAnalytics", () => import("./components/reward-analytics").then(module => ({ default: module.RewardAnalytics })));
const LazyLicenseHistory = adaptiveLazy("LicenseHistory", () => import("./components/license-history").then(module => ({ default: module.LicenseHistory })));
const LazyLicenseDetail = adaptiveLazy("LicenseDetail", () => import("./components/license-detail").then(module => ({ default: module.LicenseDetail })));
const LazyLicenseInventory = adaptiveLazy("LicenseInventory", () => import("./components/license-inventory").then(module => ({ default: module.LicenseInventory })));
const LazyNetworkAnalytics = adaptiveLazy("NetworkAnalytics", () => import("./components/network-analytics").then(module => ({ default: module.NetworkAnalytics })));
const LazyWorkspaceActions = adaptiveLazy("WorkspaceActions", () => import("./components/workspace-actions").then(module => ({ default: module.WorkspaceActions })));
const LazySettingsWorkspace = adaptiveLazy("SettingsWorkspace", () => import("./components/settings-workspace").then(module => ({ default: module.SettingsWorkspace })));
const LazyAccountPlanSummary = adaptiveLazy("AccountPlanSummary", () => import("./components/account-plan-summary").then(module => ({ default: module.AccountPlanSummary })));

type DeferredEarningLicensesProps = ComponentProps<typeof LazyEarningLicenses> & { sourceReady: boolean };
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

const shortAddress = (address: string) => address.slice(0, 6) + "…" + address.slice(-4);
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const loadSummary = (signal?: AbortSignal) => getDashboardSummary(undefined, signal);
const loadBridge = (signal?: AbortSignal) => getBridgeOverview(undefined, signal);
const loadAccount = (signal?: AbortSignal) => getAccountStatus(undefined, signal);
const loadPublicConfig = (signal?: AbortSignal) => getBridgeConfig(undefined, signal);
function RecordDetails({ label, fields, children }: { label: string; fields: Array<[string, ReactNode]>; children?: ReactNode }) {
  return <details className="record-details min-w-40 max-w-sm"><summary className="cursor-pointer font-semibold text-[var(--blue)]">{label}</summary><dl className="record-details-list mt-3 space-y-3 rounded-lg p-3">{fields.map(([name, value]) => <div key={name}><dt className="text-xs text-[var(--text-subtle)]">{name}</dt><dd className="mt-1 whitespace-normal break-all text-sm">{value ?? "—"}</dd></div>)}</dl>{children && <div className="mt-3">{children}</div>}</details>;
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
function useResource<T>(enabled: boolean, loader: (signal?: AbortSignal) => Promise<ReadEnvelope<T>>, identity: string, revision: number, onUnauthorized?: () => void) {
  const empty = { identity, data: null, loading: false, error: null, partial: false, missing: [] };
  const [result, setResult] = useState<Resource<T>>(empty);
  useEffect(() => {
    if (enabled) return startResourceRead(identity, loader, setResult, onUnauthorized);
    setResult({ identity, data: null, loading: false, error: null, partial: false, missing: [] });
  }, [enabled, loader, identity, revision, onUnauthorized]);
  return enabled && result.identity === identity ? result : empty;
}
function Surface<T>({ value, children, onRetry }: { value: Resource<T>; children: (data: T, missing: string[]) => ReactNode; onRetry?: () => Promise<void> }) {
  if (value.loading) return <p role="status" className="loading-line flex items-center gap-3 text-sm"><LoaderCircle className="animate-spin" size={16} aria-hidden="true" />Loading your account…</p>;
  if (value.error) return <Card role="alert" className="state-callout"><CardContent className="p-6 text-sm"><p>{value.error}</p>{onRetry && <Button className="mt-4" variant="outline" size="sm" onClick={() => void onRetry()}><RefreshCw size={14} aria-hidden="true" />Retry account read</Button>}</CardContent></Card>;
  if (!value.data) return null;
  return <>{value.partial && <div role="status" className="state-callout mb-5 p-4 text-sm">Some records are temporarily unavailable. Showing the data that loaded successfully.<details className="mt-2 text-xs"><summary>What’s unavailable</summary><ul className="mt-2 list-disc space-y-1 pl-4">{Array.from(new Set(value.missing.map(sourceLabel))).map(label => <li key={label}>{label}</li>)}</ul></details></div>}{children(value.data, value.missing)}</>;
}
function Empty({ children }: { children: ReactNode }) { return <p className="py-10 text-center text-sm text-[var(--text-muted)]">{children}</p>; }
function Rewards({ data, missing, earningHistory = [] }: { data: DashboardSummary; missing: string[]; earningHistory?: EarningLicenseSnapshot[] }) {
  const windows = [
    ["Today (UTC)", data.rewardWindows?.todayMicros],
    ["This week (UTC)", data.rewardWindows?.thisWeekMicros],
    ["Last 7 days", data.rewardWindows?.last7DaysMicros],
    ["Lifetime recorded", data.recordedMicros],
  ] as const;
  const exportPayouts = () => downloadCsv("nodehub-recent-payouts.csv", ["date", "amount", "source", "status"], data.withdrawals.map(row => [row.date, row.amountMicros, row.source, row.status]));
  return <><MetricStrip label="Reward balances" items={[
    { label: "Available rewards", value: reward(data.balanceMicros), details: ["USD reward value"] },
    { label: "Pending rewards", value: reward(data.pendingMicros), details: ["Awaiting allocation completion"] },
    { label: "Lifetime recorded rewards", value: reward(data.recordedMicros), details: ["USD · before withdrawal fees"] },
  ]} /><RewardValuationNote />
    <LazyRewardAnalytics daily={data.daily} />
    <Card className="table-panel mt-5"><CardHeader><CardTitle>Reward windows</CardTitle><p className="panel-note mt-1">Provider allocation summary · USD before withdrawal fees</p></CardHeader><CardContent><dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{windows.map(([label, value]) => <div key={label} className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-inset)] p-4"><dt className="metric-label">{label}</dt><dd className="mt-2 text-xl font-semibold tabular-nums text-[var(--text-strong)]">{reward(value)}</dd></div>)}</dl></CardContent></Card>
    <div className="mt-5"><LazyTrend daily={data.daily} earningHistory={earningHistory} unavailable={missing.includes("rewards.daily-statistics")} /></div>
    <Card className="table-panel mt-5"><CardHeader className="flex-row items-start justify-between gap-3"><div><CardTitle>Recent payouts</CardTitle><p className="panel-note mt-1">Loaded account payouts · export stays local to the records on this page</p></div><Button variant="outline" size="sm" disabled={missing.includes("rewards.withdrawals") || data.withdrawals.length === 0} onClick={exportPayouts}><Download size={14} aria-hidden="true" />Export CSV</Button></CardHeader><CardContent><DataTable label="Recent payouts" unavailable={missing.includes("rewards.withdrawals")} headers={["Date", "Rewards", "Source", "Status"]} rows={data.withdrawals.map(r => [dateLabel(r.date), reward(r.amountMicros), r.source, <Badge variant={r.status === "Completed" ? "success" : "warning"}>{r.status}</Badge>])} empty="No payouts returned." /></CardContent></Card>
    <LazyWorkspaceActions title="Reward workspace" description="Move from account totals to the exact license, payout, and trend view you need." actions={[{ label: "Inspect rewards by license", href: "#/nodes", detail: "Compare uptime and reward windows for each returned performance record." }, { label: "Review license inventory", href: "#/licenses", detail: "Search licenses and open review-only management actions." }, { label: "Compare reward trends", href: "#/trends", detail: "Overlay account rewards with per-license performance." }]} />
    <a href={operatorContextHref("#/nodes")} className="section-link">Explore rewards by license<ArrowRight size={15} aria-hidden="true" /></a>
  </>;
}
function Licenses({ snapshot, snapshotStatus, onRefreshInventory, performance, performanceUnavailable, performanceLoading = false, pendingRewards, pendingRewardsUnavailable, missing = [], historyContext }: { snapshot: Resource<LicenseInventorySnapshot> | null; snapshotStatus: LicenseInventoryStatus; onRefreshInventory: () => void; performance?: StatisticsOverview["licensePerformance"]; performanceUnavailable?: boolean; performanceLoading?: boolean; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable?: boolean; missing?: string[]; historyContext?: HistoryContext }) {
  const { context, updateContext } = useOperatorContext();
  const [selectedLicense, setSelectedLicense] = useState<string | null>(context.licenseId);
  const [selectedRecord, setSelectedRecord] = useState<LicenseRecord | null>(null);
  const [verifiedAliases, setVerifiedAliases] = useState<Record<string, string>>({});
  const rows = snapshot?.data?.licenses;
  const inventory = useMemo(() => rows?.map(row => Object.hasOwn(verifiedAliases, row.id) ? { ...row, alias: verifiedAliases[row.id] } : row), [rows, verifiedAliases]);
  const selected = selectedRecord?.id === selectedLicense ? selectedRecord : inventory?.find(row => row.id === selectedLicense);
  useEffect(() => {
    setSelectedLicense(context.licenseId);
    setSelectedRecord(current => current?.id === context.licenseId ? current : context.licenseId ? inventory?.find(row => row.id === context.licenseId) ?? null : null);
  }, [context.licenseId, inventory]);
  const openLicense = useCallback((license: LicenseRecord) => { setSelectedLicense(license.id); setSelectedRecord(license); updateContext({ licenseId: license.id }); }, [updateContext]);
  const backToInventory = useCallback(() => { setSelectedLicense(null); updateContext({ licenseId: null }); }, [updateContext]);
  // A confirmed alias write is the one catalog change the operator makes from
  // this page, so the cached snapshot is dropped instead of being served for the
  // rest of its seven days.
  const rememberAlias = (licenseId: string, alias: string) => {
    setVerifiedAliases(previous => ({ ...previous, [licenseId]: alias }));
    if (historyContext?.identity && historyContext.identity !== "signed-out") invalidateLicenseInventory(historyContext.identity);
  };
  if (selected) return <LazyLicenseDetail key={selected.id} license={selected} onBack={backToInventory} historyContext={historyContext} inventoryPage={selected.sourcePage ?? 1} onAliasSaved={(alias: string) => rememberAlias(selected.id, alias)} />;
  return <LazyLicenseInventory snapshot={snapshot} snapshotStatus={snapshotStatus} onRefreshInventory={onRefreshInventory} performance={performance} performanceUnavailable={performanceUnavailable} performanceLoading={performanceLoading} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} missing={missing} historyContext={historyContext} onOpen={openLicense} onAliasSaved={rememberAlias} />;
}
type NodeDisplayRow = { licenseId?: string; nodeId?: string | null; alias?: string | null; leased?: boolean | null; bound?: boolean | null; flagged?: boolean | null; uptime7d?: number | null; ups24hMicros?: string | number | null; ups7dMicros?: string | number | null; ups30dMicros?: string | number | null; upsAllMicros?: string | number | null };
function Nodes({ data, missing, historyContext, earningHistory = [] }: { data: StatisticsOverview; missing: string[]; historyContext?: HistoryContext; earningHistory?: EarningLicenseSnapshot[] }) {
  const { context, updateContext } = useOperatorContext();
  const [selectedLicense, setSelectedLicense] = useState<string | null>(context.licenseId);
  const [query, setQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const initialNodeStatus = context.status === "bound" || context.status === "leased" || context.status === "flagged" ? context.status : "all";
  const [statusFilter, setStatusFilter] = useState<"all" | "bound" | "leased" | "flagged">(initialNodeStatus);
  const [sortBy, setSortBy] = useState<"rewards" | "uptime" | "alias">("rewards");
  const fleet = data.fleetSummary[0];
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const directorySearch = useLicenseDirectorySearch({ query, page: searchPage, pageSize: 100, identity: historyContext?.identity, revision: historyContext?.revision, enabled: Boolean(historyContext?.identity && normalizedQuery), onUnauthorized: historyContext?.onUnauthorized });
  const searchActive = normalizedQuery.length > 0;
  // A durable index answers with `coverage.state: "building"` while it is assembled
  // across invocations, which is progress rather than an empty result set.
  const directoryBuild = directorySearch?.data?.coverage.state === "building" ? directorySearch.data.coverage : null;
  const searchPending = searchActive && (!directorySearch || directorySearch.loading || directoryBuild !== null);
  const searchUnavailable = searchActive && Boolean(directorySearch?.error && !directorySearch.data);
  const performanceByLicense = useMemo(() => new Map(data.licensePerformance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [data.licensePerformance]);
  const searchRows = useMemo<NodeDisplayRow[]>(() => (directorySearch?.data?.licenses ?? []).map(record => {
    const performance = performanceByLicense.get(record.id);
    return performance ?? { licenseId: record.id, nodeId: record.nodeId, alias: record.alias, leased: record.isLeased, bound: record.isBound, flagged: record.flagged, uptime7d: record.uptime, ups24hMicros: null, ups7dMicros: null, ups30dMicros: null, upsAllMicros: null };
  }), [directorySearch?.data?.licenses, performanceByLicense]);
  const baseFleet: NodeDisplayRow[] = searchActive ? searchRows : data.licensePerformance;
  const stage = (row: NodeDisplayRow) => row.flagged ? "Flagged" : row.leased ? "Leased" : row.bound ? "Bound" : "Unassigned";
  const visibleFleet = useMemo(() => baseFleet.filter(row => {
    const values = [row.alias, row.licenseId, row.nodeId].map(value => value?.toLocaleLowerCase() ?? "");
    const matchesQuery = !normalizedQuery || values.some(value => value.includes(normalizedQuery));
    const matchesStatus = statusFilter === "all" || statusFilter === "bound" && row.bound || statusFilter === "leased" && row.leased || statusFilter === "flagged" && row.flagged;
    return matchesQuery && matchesStatus;
  }).slice().sort((a, b) => {
    if (sortBy === "uptime") return (b.uptime7d ?? -1) - (a.uptime7d ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "alias") return (a.alias ?? a.licenseId ?? "").localeCompare(b.alias ?? b.licenseId ?? "");
    return Number(b.ups7dMicros ?? -1) - Number(a.ups7dMicros ?? -1) || (a.alias ?? a.licenseId ?? "").localeCompare(b.alias ?? b.licenseId ?? "");
  }), [baseFleet, normalizedQuery, sortBy, statusFilter]);
  useEffect(() => {
    setSelectedLicense(context.licenseId ?? null);
    if (context.status === "bound" || context.status === "leased" || context.status === "flagged" || context.status === "all") setStatusFilter(context.status);
  }, [context.licenseId, context.status, data.licensePerformance]);
  const openLicenseHistory = (licenseId: string) => { setSelectedLicense(licenseId); updateContext({ licenseId }); };
  const changeNodeStatus = (value: "all" | "bound" | "leased" | "flagged") => { setStatusFilter(value); updateContext({ status: value }); };
  const exportFleet = () => downloadCsv("nodehub-fleet-performance.csv", ["alias", "license_id", "node_id", "stage", "bound", "leased", "flagged", "uptime_7d", "rewards_24h", "rewards_7d", "rewards_all"], visibleFleet.map(row => [row.alias ?? "", row.licenseId ?? "", row.nodeId ?? "", stage(row), row.bound, row.leased, row.flagged, row.uptime7d ?? "", row.ups24hMicros, row.ups7dMicros, row.upsAllMicros]));
  return <div className="space-y-5"><MetricStrip label="Fleet rewards" items={[
    { label: "Bound licenses", value: count(fleet?.boundLicenses) },
    { label: "Available to lease", value: count(fleet?.availableToLease) },
    { label: "24-hour rewards", value: reward(fleet?.ups24hMicros), details: ["USD before fees"] },
    { label: "7-day rewards", value: reward(fleet?.ups7dMicros), details: ["USD before fees"] },
    { label: "30-day rewards", value: reward(fleet?.ups30dMicros), details: ["USD before fees"] },
    { label: "Flagged licenses", value: count(fleet?.flaggedLicenses) },
  ]} />
    <MetricStrip label="Fleet uptime" items={[
      { label: "Average uptime", value: formatUptime(fleet?.avgUptime), details: ["Unetwork fleet summary"] },
      { label: "Best uptime", value: formatUptime(fleet?.bestUptime) },
      { label: "Worst uptime", value: formatUptime(fleet?.worstUptime) },
    ]} />
    <Card className="table-panel mt-5"><CardHeader className="gap-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Fleet performance</CardTitle><p className="panel-note mt-1">Search, sort, export, and expand a returned license without leaving the fleet view.</p></div><Button variant="outline" size="sm" disabled={visibleFleet.length === 0} onClick={exportFleet}><Download size={14} aria-hidden="true" />Export CSV</Button></div><div className="command-bar mb-0"><label className="chart-control-label flex-1"><span>Search all fleet licenses</span><Input aria-label="Search all fleet licenses" name="fleet-search" autoComplete="off" type="search" placeholder="Alias, license ID, or last 4" value={query} onChange={event => { setQuery(event.target.value); setSearchPage(1); }} /></label><label className="chart-control-label"><span>Status</span><select aria-label="Filter fleet by status" className="ui-select" value={statusFilter} onChange={event => changeNodeStatus(event.target.value as typeof statusFilter)}><option value="all">All returned</option><option value="bound">Bound</option><option value="leased">Leased</option><option value="flagged">Flagged</option></select></label><label className="chart-control-label"><span>Sort</span><select aria-label="Sort fleet records" className="ui-select" value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)}><option value="rewards">Highest 7D rewards</option><option value="uptime">Highest uptime</option><option value="alias">Alias</option></select></label></div></CardHeader><CardContent>
      {searchPending && <p role="status" className="loading-line mb-3">Searching the complete provider-reported inventory…</p>}
      {searchUnavailable && <p role="alert" className="state-callout mb-3 p-3 text-sm">The complete inventory search is unavailable right now. Clear the query to browse the loaded performance page.</p>}
      <p className="mb-3 text-xs text-[var(--text-muted)]">{searchActive ? searchPending ? `${directoryBuild ? `${directoryBuild.indexedCount.toLocaleString()} of ${directoryBuild.providerTotal?.toLocaleString() ?? "—"} licenses indexed so far` : "Indexing the complete provider-reported inventory…"}` : `${visibleFleet.length.toLocaleString()} of ${directorySearch?.data?.pagination.totalCount?.toLocaleString() ?? "—"} indexed license matches` : `${visibleFleet.length} of ${data.licensePerformance.length} performance records returned on this page.`}</p>
      <DataTable label="Fleet performance" unavailable={missing.includes("statistics.license-performance")} headers={["License / node details", "Stage", "7d uptime", "24h rewards", "7d rewards", "Total rewards"]} rows={visibleFleet.map((r, i) => [
        <RecordDetails label={r.alias || (r.licenseId ? shortAddress(r.licenseId) : "License " + (i + 1))} fields={[["License ID", r.licenseId], ["Node ID", r.nodeId], ["Leased", r.leased == null ? "—" : r.leased ? "Yes" : "No"], ["Flagged", r.flagged == null ? "—" : r.flagged ? "Yes" : "No"], ["30-day rewards", reward(r.ups30dMicros)]]}>{historyContext && r.licenseId && <Button variant="outline" size="sm" onClick={() => openLicenseHistory(r.licenseId!)}>View reward & uptime history</Button>}</RecordDetails>,
        <Badge variant={r.flagged ? "warning" : r.leased || r.bound ? "success" : "muted"}>{stage(r)}</Badge>, formatUptime(r.uptime7d), reward(r.ups24hMicros), reward(r.ups7dMicros), reward(r.upsAllMicros),
      ])} empty={searchPending ? "Searching the complete license index…" : searchUnavailable ? "Search is unavailable. Clear the query to browse the loaded performance page." : searchActive ? "No indexed licenses match these filters." : data.licensePerformance.length ? "No returned fleet records match these filters." : "No fleet performance records returned."} />
      {searchActive && <LicenseDirectoryPagination label="Fleet license search" info={directorySearch?.data?.pagination} loading={Boolean(directorySearch?.loading)} onChange={setSearchPage} />}
    </CardContent></Card>{selectedLicense && historyContext && <div className="mt-5"><LazyLicenseHistory key={selectedLicense} licenseId={selectedLicense} initiallyOpened {...historyContext} /></div>}<LazyWorkspaceActions title="Fleet actions" description="Take the next operator action without losing the current performance context." actions={[{ label: "Manage license inventory", href: "#/licenses", detail: "Open bulk selection, row diagnostics, and lease-review actions." }, { label: "Review reward history", href: "#/rewards", detail: "Inspect allocations and payout records for the account." }, { label: "Compare uptime trends", href: "#/trends", detail: "Open combined reward and uptime charts." }]} /><LazyNetworkAnalytics data={data} /><LazyTrend daily={data.daily ?? []} earningHistory={earningHistory} unavailable={missing.includes("rewards.daily-statistics")} /></div>;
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
  return <div className="space-y-5"><MetricStrip label="Bridge summary" items={[
    { label: "Supported chains", value: count(data.configuredChainCount) },
    { label: "Assets in transit", value: count(data.transitAssetCount) },
    { label: "Bridge requests", value: count(data.requestCount) },
  ]} /><Card className="table-panel"><CardHeader className="gap-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Bridge activity</CardTitle><p className="panel-note mt-1">Inspect returned requests and export the loaded read-only activity.</p></div><Button variant="outline" size="sm" disabled={visibleRequests.length === 0} onClick={exportRequests}><Download size={14} aria-hidden="true" />Export CSV</Button></div><div className="command-bar mb-0"><label className="chart-control-label flex-1"><span>Search requests</span><Input aria-label="Search bridge requests" name="bridge-search" autoComplete="off" type="search" placeholder="Search request, asset, or chain" value={query} onChange={event => setQuery(event.target.value)} /></label><label className="chart-control-label"><span>Status</span><select aria-label="Filter bridge requests by status" className="ui-select" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="all">All returned</option>{statuses.map(status => <option key={status} value={status}>{status}</option>)}</select></label></div></CardHeader><CardContent><p className="mb-3 text-xs text-[var(--text-muted)]">{visibleRequests.length} of {data.requests.length} requests returned on this page.</p><DataTable label="Bridge activity" unavailable={data.requestCount == null} headers={["Created / request", "Route", "Asset", "Licenses", "Status"]} rows={visibleRequests.map(request => [<RecordDetails label={dateLabel(request.createdAt)} fields={[["Request ID", request.requestId], ["Created (UTC)", request.createdAt], ["Asset kind", request.assetKind], ["Amount owed", request.amountOwedWei ? request.amountOwedWei + " wei" : "Not reported"]]} />, request.srcChainId + " → " + request.dstChainId, request.assetKind ?? "Not reported", request.licenseCount, <Badge variant={String(request.status ?? "").toLocaleLowerCase().includes("complete") ? "success" : "info"}>{request.status ?? "Not reported"}</Badge>])} empty={data.requestCount == null ? "Bridge history is unavailable." : data.requests.length ? "No returned bridge requests match these filters." : "No bridge requests returned."} /></CardContent></Card>
    <Card className="table-panel"><CardHeader><CardTitle>Bridge networks</CardTitle><p className="panel-note mt-1">Provider-reported configuration for supported routes. No transfer is initiated from this view.</p></CardHeader><CardContent><div className="group-summary-grid">{data.chains?.length ? data.chains.map(chain => <div className="group-summary-card" key={String(chain.chainId) + chain.name}><span className="license-chip-dot" aria-hidden="true" /><span className="min-w-0"><strong>{chain.name || `Chain ${chain.chainId}`}</strong><span>Chain {chain.chainId} · {chain.claimRequired ? "Claim required" : "No claim reported"}</span><span className="break-all font-mono">Bridge {chain.bridgeAddress}</span></span></div>) : <p className="panel-note">Bridge network configuration is unavailable.</p>}</div>{data.quote && <div className="metric-inset mt-4 rounded-lg border border-[var(--border-soft)] p-4"><p className="metric-label">Latest bridge estimate</p><div className="mt-3 grid gap-3 sm:grid-cols-3"><div><span className="panel-note">Destination chain</span><strong className="mt-1 block text-sm">{data.quote.dstChainId}</strong></div><div><span className="panel-note">Estimated owed</span><strong className="mt-1 block text-sm font-mono">{data.quote.estimatedOwedWei} wei</strong></div><div><span className="panel-note">Sampled</span><strong className="mt-1 block text-sm">{dateLabel(data.quote.sampledAt)}</strong></div></div></div>}</CardContent></Card><LazyWorkspaceActions title="Bridge actions" description="Bridge activity is available for monitoring; transaction creation and signing remain outside NodeHub until the upstream contract is verified." actions={[{ label: "Review licenses in transit", href: "#/licenses", detail: "Open inventory and choose the In transit filter." }, { label: "Inspect security state", href: "#/security", detail: "Review account verification and session-related information." }, { label: "Create or sign transfer", detail: "Read-only bridge mode is active; no transfer write is available.", disabled: true }]} /><p className="panel-note">Read-only bridge activity. Creating or signing transfers is not supported in NodeHub yet.</p></div>;
}
function Account({ data, settings, missing = [], accent = "#0b8f4e", onAccentColorChange = () => {}, onAccentColorReset = () => {} }: { data: AccountStatus; settings: boolean; missing?: string[]; accent?: string; onAccentColorChange?: (value: string) => void; onAccentColorReset?: () => void }) {
  if (settings) return <div className="space-y-5"><LazySettingsWorkspace data={data} missing={missing} accent={accent} onAccentColorChange={onAccentColorChange} onAccentColorReset={onAccentColorReset} /><LazyWorkspaceActions title="Settings actions" description="Keep settings review, license actions, and account security in the same operating loop." actions={[{ label: "Open license actions", href: "#/licenses", detail: "Review per-license settings, aliases, lease state, and inventory actions." }, { label: "Review security status", href: "#/security", detail: "Inspect account verification and session-related information." }, { label: "Save preference changes", detail: "Provider authorization and post-write readback are not verified.", disabled: true }]} /></div>;
  return <div className="grid gap-5 lg:grid-cols-2">
    <Card><CardHeader><CardTitle>Identity verification</CardTitle></CardHeader><CardContent>
      {missing.includes("kyc.status") ? <Empty>Verification status is temporarily unavailable.</Empty> : <>
        <p className="text-xl font-semibold text-[var(--text-strong)]">{data.kyc?.status ?? "No verification status returned"}</p>
        <p className="mt-2 text-sm text-[var(--text-muted)]">Last verified: {dateLabel(data.kyc?.verifiedAt)}</p>
      </>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Messages</CardTitle></CardHeader><CardContent>
      {missing.includes("messaging.conversations") ? <Empty>Message counts are temporarily unavailable.</Empty> : <>
        <p className="text-2xl font-semibold text-[var(--text-strong)]">{count(data.messaging?.unreadCount)} <span className="text-sm font-normal text-[var(--text-subtle)]">unread</span></p>
        <p className="mt-2 text-sm text-[var(--text-muted)]">{count(data.messaging?.conversationCount)} conversations</p>
      </>}
      <p className="panel-note mt-6">This page shows account-level message counts. Open a leased license in Licenses to view its verified conversation and target its ULO.</p>
    </CardContent></Card>
    <LazyWorkspaceActions title="Security actions" description="Keep identity, session, and account data in one review loop." actions={[{ label: "Refresh account session", href: "#/overview", detail: "Return to the account summary and reload current data." }, { label: "Review lease preferences", href: "#/settings", detail: "Inspect marketplace and default lease values." }, { label: "Open license messaging", href: "#/licenses", detail: "Choose a leased license to view its verified conversation." }]} />
  </div>;
}

function Pagination({ label, page, info, loading, onChange }: { label: string; page: number; info?: PageInfo; loading: boolean; onChange: (page: number) => void }) {
  return <nav aria-label={label + " pagination"} className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]">
    <span aria-live="polite">Page {page}{info?.returnedCount != null ? " · " + info.returnedCount + " returned" : ""}{info?.totalCount != null ? " · " + count(info.totalCount) + " total" : ""}</span>
    <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => onChange(page - 1)}>Previous</Button>
      <Button variant="outline" size="sm" disabled={loading || !info?.nextPage || info.unavailable} onClick={() => { if (info?.nextPage) onChange(info.nextPage); }}>Next</Button>
    </div>
  </nav>;
}

function History({ identity, revision, onUnauthorized }: { identity: string; revision: number; onUnauthorized: () => void }) {
  const [kind, setKind] = useState<"payouts" | "allocations">("payouts");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const loader = useCallback((signal?: AbortSignal) => kind === "payouts" ? getRewardsWithdrawals(page, undefined, signal) : getRewardsAllocations(page, undefined, signal), [kind, page]);
  const history = useResource<RewardsHistory>(true, loader, identity + ":" + kind + ":" + page, revision + retry, onUnauthorized);
  return <section className="mt-6" aria-label="Rewards history">
    <div className="mb-4 flex flex-wrap items-center gap-2">{(["payouts", "allocations"] as const).map(k => <Button key={k} variant={kind === k ? "default" : "outline"} size="sm" aria-pressed={kind === k} onClick={() => { setKind(k); setPage(1); }}>{k === "payouts" ? "Payout history" : "Reward allocations"}</Button>)}</div>
    <Surface value={history} onRetry={async () => setRetry(value => value + 1)}>{data => {
      const payouts = data.withdrawals ?? [];
      const allocations = data.allocations ?? [];
      const exportHistory = () => kind === "payouts"
        ? downloadCsv("nodehub-payout-history.csv", ["date", "amount", "source", "status"], payouts.map(row => [row.date, row.amountMicros, row.source, row.status]))
        : downloadCsv("nodehub-reward-allocations.csv", ["created_at", "type", "amount", "available_at", "completed_at"], allocations.map(row => [row.createdAt, row.type, row.amountMicros, row.availableAt ?? "", row.completedAt ?? ""]));
      const hasRows = kind === "payouts" ? payouts.length > 0 : allocations.length > 0;
      return <Card className="table-panel"><CardHeader className="flex-row items-start justify-between gap-3"><div><CardTitle>{kind === "payouts" ? "Payout history" : "Reward allocations"}</CardTitle><p className="panel-note mt-1">Page-scoped provider records · export contains only loaded rows</p></div><Button variant="outline" size="sm" disabled={!hasRows} onClick={exportHistory}><Download size={14} aria-hidden="true" />Export CSV</Button></CardHeader><CardContent>{kind === "payouts"
        ? <DataTable label="Payout history" headers={["Date", "Rewards", "Status"]} rows={payouts.map(r => [dateLabel(r.date), reward(r.amountMicros), r.status])} empty="No payouts returned on this page." />
        : <DataTable label="Reward allocations" headers={["Created", "Type", "Rewards", "Available", "Completed"]} rows={allocations.map(r => [dateLabel(r.createdAt), r.type, reward(r.amountMicros), dateLabel(r.availableAt), dateLabel(r.completedAt)])} empty="No allocations returned on this page." />
      }</CardContent></Card>;
    }}</Surface>
    <Pagination label="Rewards history" page={page} info={history.data?.pagination} loading={history.loading} onChange={setPage} />
  </section>;
}

export function App() {
  const active = useDashboardPage();
  const { wallet, connect, cancelConnection, refreshWallet } = useWallet();
  const [session, setSession] = useState<AccountSession>(signedOutSession);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [checking, setChecking] = useState(true), [signing, setSigning] = useState(false), [authError, setAuthError] = useState<string | null>(null), [revision, setRevision] = useState(0), [taskLoading, setTaskLoading] = useState(false);
  const signInController = useRef<AbortController | null>(null), signInAttempt = useRef(0);
  const authenticated = session.authenticated && (session.demo || ((!wallet.address || session.walletAddress?.toLowerCase() === wallet.address.toLowerCase()) && (!wallet.chainId || wallet.chainId === session.chainId)));
  const [authErrorCode, setAuthErrorCode] = useState<string | null>(null);
  const walletActionError = authErrorCode === "WALLET_REQUEST_TIMEOUT" || authErrorCode === "WALLET_SIGNATURE_REJECTED";
  const connection = connectionPresentation({ authenticated, demo: session.demo === true, walletReady: wallet.status === "connected", walletAvailable: wallet.status !== "unsupported", walletError: wallet.status === "error" || walletActionError, checking: checking || wallet.status === "checking", busy: signing, errorCode: authErrorCode });
  const identity = session.walletAddress ?? "signed-out";
  const licensesActive = authenticated && active === "Licenses";
  const theme = useTheme(identity);
  const expireSession = useCallback(() => {
    if (identity !== "signed-out") invalidateLicenseInventory(identity);
    setSession(signedOutSession);
    setAuthErrorCode(null);
    setAuthError("Your account session has ended. Sign in to Unetwork again to reload your data.");
  }, [identity]);
  const [licensePage, setLicensePage] = useState(1), [nodePage, setNodePage] = useState(1);
  const [earningCounts, setEarningCounts] = useState<EarningLicenseCounts | null>(null);
  const licenseLoader = useCallback((signal?: AbortSignal) => getLicensesOverview(licensePage, undefined, signal), [licensePage]);
  const pendingLicenseRewardsLoader = useCallback((signal?: AbortSignal) => getLicensePendingRewards(undefined, signal), []);
  const fleetLoader = useCallback((signal?: AbortSignal) => getFleetPerformanceScan(undefined, signal), []);
  const nodeLoader = useCallback((signal?: AbortSignal) => getStatisticsOverview(nodePage, undefined, signal), [nodePage]);
  useEffect(() => { setLicensePage(1); setNodePage(1); setEarningCounts(null); }, [identity]);
  const summary = useResource(authenticated && ["Overview", "Rewards", "Trends", "Insights", "Network Incentives"].includes(active), loadSummary, identity, revision, expireSession);
  // Licenses no longer reads the 20-row provider page: its catalog comes from the
  // cached snapshot and its live columns from the complete fleet scan below.
  const licenses = useResource(authenticated && ["Dispenser", "Messages"].includes(active), licenseLoader, identity + ":licenses:" + licensePage, revision, expireSession);
  const pendingLicenseRewards = useResource(licensesActive, pendingLicenseRewardsLoader, identity + ":license-pending-rewards", revision, expireSession);
  const fleet = useResource(licensesActive, fleetLoader, identity + ":fleet-performance", revision, expireSession);
  const inventory = useLicenseInventorySnapshot({ identity, enabled: licensesActive, onUnauthorized: expireSession });
  const nodes = useResource(authenticated && ["Overview", "Nodes", "Trends", "Insights", "Network Incentives"].includes(active), nodeLoader, identity + ":nodes:" + nodePage, revision, expireSession);
  const bridge = useResource(authenticated && active === "Bridge", loadBridge, identity, revision, expireSession);
  const account = useResource(authenticated && ["Security", "Settings", "Messages"].includes(active), loadAccount, identity, revision, expireSession);
  // The bridge reference is only needed to decorate the signed-out wallet
  // card. Avoid starting it during an already-authenticated dashboard load.
  const publicConfig = useResource(!authenticated && !checking, loadPublicConfig, "public", revision);
  useEffect(() => { let mounted = true; getAccountSession().then(s => { if (mounted) { setSession(s); setLastUpdated(new Date()); } }).catch(error => { if (!mounted) return; setAuthErrorCode(error instanceof SignInError ? error.code : null); setAuthError(error instanceof SignInError ? error.message : "NodeHub could not check the account session. Refresh and try again."); }).finally(() => { if (mounted) setChecking(false); }); return () => { mounted = false; }; }, []);
  useEffect(() => {
    if (session.authenticated && !session.demo && ((wallet.address && wallet.address.toLowerCase() !== session.walletAddress?.toLowerCase()) || (wallet.chainId && wallet.chainId !== session.chainId))) {
      if (identity !== "signed-out") invalidateLicenseInventory(identity);
      setSession(signedOutSession); void signOut().catch(() => {});
    }
  }, [identity, wallet.address, wallet.chainId, session.walletAddress, session.chainId, session.authenticated, session.demo]);
  const enterDemo = async () => {
    if (signing || checking) return;
    setSigning(true); setAuthError(null); setAuthErrorCode(null);
    try {
      const demoSession = await getAccountSession();
      if (!demoSession.authenticated || !demoSession.demo) {
        setAuthError("Demo mode is not enabled on this backend. Start the fixture BFF with BFF_DEMO_SESSION=1, then try again.");
        return;
      }
      setSession(demoSession); setLastUpdated(new Date()); setRevision(v => v + 1);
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
      const s = await signIn(connected, controller.signal);
      if (controller.signal.aborted || signInAttempt.current !== attempt) return;
      setSession(s); setLastUpdated(new Date()); setRevision(v => v + 1);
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
    setSigning(true); setAuthError(null); setAuthErrorCode(null);
    try {
      if (session.demo) {
        if (identity !== "signed-out") invalidateLicenseInventory(identity);
        setSession(signedOutSession);
        setLastUpdated(new Date());
        setRevision(v => v + 1);
        return;
      }
      const r = await signOut();
      if (identity !== "signed-out") invalidateLicenseInventory(identity);
      setSession(signedOutSession);
      if (!r.upstreamRevoked) setAuthError("You are signed out of NodeHub. Unetwork’s session revocation could not be confirmed.");
    }
    catch { setAuthError("Sign-out could not be completed. Please try again."); }
    finally { setSigning(false); }
  };
  const refresh = useCallback(async () => {
    await refreshWallet();
    try { setSession(await getAccountSession()); setLastUpdated(new Date()); setRevision(v => v + 1); }
    catch (error) { setAuthErrorCode(error instanceof SignInError ? error.code : null); setAuthError(error instanceof SignInError ? error.message : "NodeHub could not check the account session. Refresh and try again."); throw error; }
  }, [refreshWallet]);
  const loading = summary.loading || licenses.loading || pendingLicenseRewards.loading || fleet.loading || nodes.loading || bridge.loading || account.loading || taskLoading;
  const fleetReadFailed = fleet.error != null || fleet.partial;
  const fleetReadLoading = !fleetReadFailed && (fleet.loading || fleet.data == null);
  return <DashboardShell active={active} connection={connection} walletLabel={session.demo ? "Demo wallet · Local chain" : wallet.address ? "Wallet · " + shortAddress(wallet.address) + " · Chain " + (wallet.chainId ?? "—") : wallet.status === "unsupported" ? "Use a wallet-enabled browser" : "Coinbase Wallet or another browser wallet"} authenticated={authenticated} busy={signing} loading={loading} onLogout={logout} onConnect={login} demoMode={Boolean(session.demo)} lastUpdated={lastUpdated} theme={theme.theme} onToggleTheme={theme.toggle} onRefresh={refresh}>
    {authError && connection.phase !== "blocked" && <div role="alert" className="state-callout mb-5 p-5 text-sm leading-6">{authError}</div>}
    {checking ? <p className="text-sm text-[var(--text-muted)]">Checking your account session…</p> : !authenticated ? <ConnectAccountCard state={connection} walletMessage={walletActionError ? authError : wallet.message} onSignIn={login} onEnterDemo={enterDemo} onCancel={cancelLogin} chains={publicConfig.data?.chains} /> : <div key={"account-content:" + identity}><Suspense fallback={<WorkspaceLoading />}>
      {["Settings", "Security"].includes(active) && <div className="mb-5"><LazyAccountPlanSummary session={session} /></div>}
      {["Overview", "Rewards"].includes(active) ? <>
        <Surface value={summary} onRetry={refresh}>{(data, missing) => active === "Overview" ? <LazyOverview data={data} missing={missing} demo={session.demo === true} earningHistory={earningCounts?.history} statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} onRetry={refresh} /> : <Rewards data={data} missing={missing} earningHistory={earningCounts?.history} />}</Surface>
        {active === "Rewards" && <History key={identity} identity={identity} revision={revision} onUnauthorized={expireSession} />}
      </> : active === "Licenses" ? <Licenses snapshot={inventory.resource} snapshotStatus={licenseInventoryStatus(licensesActive, inventory.resource)} onRefreshInventory={inventory.refresh} performance={fleet.data && !fleetReadFailed ? fleet.data.rows : undefined} performanceUnavailable={fleetReadFailed} performanceLoading={fleetReadLoading} pendingRewards={pendingLicenseRewards.data && !pendingLicenseRewards.error && !pendingLicenseRewards.partial ? pendingLicenseRewards.data : undefined} pendingRewardsUnavailable={pendingLicenseRewards.error != null || pendingLicenseRewards.partial || pendingLicenseRewards.missing.length > 0} missing={inventory.resource?.missing ?? []} historyContext={{ identity, revision, onUnauthorized: expireSession }} />
      : active === "Nodes" ? <>
        <Surface value={nodes} onRetry={refresh}>{(data, missing) => <Nodes data={data} missing={missing} earningHistory={earningCounts?.history} historyContext={{ identity, revision, onUnauthorized: expireSession }} />}</Surface>
        <Pagination label="Fleet" page={nodePage} info={nodes.data?.pagination} loading={nodes.loading} onChange={setNodePage} />
      </> : active === "Trends" ? <>
        <Surface value={summary} onRetry={refresh}>{(summaryData, summaryMissing) => <Surface value={nodes} onRetry={refresh}>{(statisticsData) => <LazyTrends summary={summaryData} summaryMissing={summaryMissing} statistics={statisticsData} historyContext={{ identity, revision, onUnauthorized: expireSession }} />}</Surface>}</Surface>
        <Pagination label="Trend license performance" page={nodePage} info={nodes.data?.pagination} loading={nodes.loading} onChange={setNodePage} />
      </> : active === "Insights" ? <Surface value={summary} onRetry={refresh}>{(summaryData, summaryMissing) => <LazyInsightsWorkspace summary={summaryData} summaryMissing={summaryMissing} statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} earningCounts={earningCounts} earningHistory={earningCounts?.history} />}</Surface>
      : active === "Tasks" ? <LazyTasksWorkspace identity={identity} revision={revision} onUnauthorized={expireSession} onLoadingChange={setTaskLoading} />
      : active === "Dispenser" ? <Surface value={licenses} onRetry={refresh}>{(data, missing) => <LazyDispenserWorkspace data={data} missing={missing} historyContext={{ identity, revision, onUnauthorized: expireSession }} pagination={<Pagination label="Dispenser inventory" page={licensePage} info={licenses.data?.pagination} loading={licenses.loading} onChange={setLicensePage} />} />}</Surface>
      : active === "Messages" ? <LazyMessagesWorkspace data={account.data} missing={account.missing} accountError={account.error} onRetryAccount={refresh} licenses={licenses.data} licensesMissing={licenses.error ? [...licenses.missing, "licenses.list"] : licenses.missing} licensesLoading={licenses.loading} targetPagination={<Pagination label="Messaging license targets" page={licensePage} info={licenses.data?.pagination} loading={licenses.loading} onChange={setLicensePage} />} historyContext={{ identity, revision, onUnauthorized: expireSession }} />
      : active === "Network Incentives" ? <Surface value={summary} onRetry={refresh}>{(summaryData, summaryMissing) => <LazyNetworkIncentivesWorkspace summary={summaryData} summaryMissing={summaryMissing} statistics={nodes.data ?? undefined} statisticsMissing={nodes.missing} statisticsLoading={nodes.loading} earningCounts={earningCounts} earningHistory={earningCounts?.history} />}</Surface>
      : active === "Bridge" ? <Surface value={bridge} onRetry={refresh}>{data => <Bridge data={data} />}</Surface> : <Surface value={account} onRetry={refresh}>{(data, missing) => <Account data={data} missing={missing} settings={active === "Settings"} accent={theme.accent} onAccentColorChange={theme.setAccentColor} onAccentColorReset={theme.resetAccent} />}</Surface>}
    </Suspense></div>}
    {authenticated && ["Overview", "Rewards", "Nodes", "Insights", "Network Incentives"].includes(active) && <Suspense fallback={null}><DeferredEarningLicenses key={"earning-licenses:" + identity} identity={identity} revision={revision} onUnauthorized={expireSession} onCountsChange={setEarningCounts} initialCounts={earningCounts} daily={summary.data?.daily ?? null} rewardWindows={summary.data?.rewardWindows} dailyUnavailable={!summary.data || summary.missing.includes("rewards.daily-statistics")} sourceReady={summary.data !== null || summary.error !== null} /></Suspense>}
  </DashboardShell>;
}
