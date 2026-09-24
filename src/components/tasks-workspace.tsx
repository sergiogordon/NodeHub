import { Download, Info, ListChecks, LockKeyhole, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getRewardsAllocations, type RewardAllocation, type RewardsHistory } from "../lib/bff-client";
import { formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { isPendingUnlock, taskAllocationStatus, unlockDayLabel, unlockLabel } from "../lib/task-allocation";
import { CLI_TASK_KEY, taskFamily, type TaskFamily } from "../lib/task-families";
import { getTaskFamilyTotals, taskFamilyCoverageLabel, type TaskFamilyTotals } from "../lib/task-families-scan";
import { parseTasksViewState, replaceTasksViewState, type TasksViewState } from "../lib/tasks-view-state";
import type { HistoryContext } from "./license-history";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";
import { downloadCsv } from "../lib/csv";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

type TaskBucket = {
  key: string;
  label: string;
  blurb: string;
  known: boolean;
  isTelemetry: boolean;
  /** Rows on the loaded page, or the walk's account-wide count when it is complete. */
  allocationCount: number | null;
  /** Page sample: allocations returned for this family. Account-wide: distinct positive-license count. */
  licenseCount: number | null;
  rows: RewardAllocation[];
  amountMicros: bigint | null;
  scope: "account" | "page" | "discovered";
};

type AccountPendingProps = {
  accountPendingMicros?: string | null;
  accountPendingFetchedAt?: string | null;
  accountPendingLoading?: boolean;
  accountPendingError?: string | null;
  accountPendingPartial?: boolean;
};

function parseAmount(rows: RewardAllocation[]) {
  let total = 0n;
  for (const row of rows) {
    if (row.amountMicros == null || !/^[-]?\d+$/.test(row.amountMicros)) return null;
    total += BigInt(row.amountMicros);
  }
  return total;
}

/**
 * The records table names the provider family rather than the raw key, and keeps
 * the provider's own description beside it when the two agree on nothing, so an
 * unlabelled Telemetry allocation is never shown as an unreported row.
 */
function allocationRecordLabel(row: RewardAllocation) {
  const label = taskFamily(row.taskKey).label;
  const description = row.description?.trim();
  if (!description || description.toLocaleLowerCase() === label.toLocaleLowerCase()) return label;
  return label + " - " + description;
}

function allocationTone(status: string): "success" | "warning" | "info" {
  return status === "Completed" ? "success" : status === "Pending" || status === "Pending unlock" ? "warning" : "info";
}

function hasPositiveMicros(value: string | null | undefined) {
  return typeof value === "string" && /^\d+$/.test(value) && BigInt(value) > 0n;
}

function AccountPendingBanner({ accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: AccountPendingProps) {
  const hasAccountPending = hasPositiveMicros(accountPendingMicros);
  if (hasAccountPending) return <div role="note" className="state-callout flex flex-wrap items-start gap-3 p-4 text-sm leading-6"><LockKeyhole size={16} className="mt-1 shrink-0" aria-hidden="true" /><div><strong>Account pending rewards</strong><p>The provider account summary reports {formatRewards(accountPendingMicros)} in pending rewards. Delayed rewards such as Extended Telemetry count toward earned totals but remain unavailable to withdraw until the provider releases them.</p>{accountPendingFetchedAt && <p className="panel-note mt-1">Account summary read {formatTimestampUtc(accountPendingFetchedAt)} UTC{accountPendingPartial ? " · other account sources are partial" : ""}{accountPendingError ? " · latest refresh failed; showing the prior read" : accountPendingLoading ? " · refreshing" : ""}.</p>}</div></div>;
  if (accountPendingLoading) return <p role="status" className="panel-note">Loading account pending rewards…</p>;
  if (accountPendingError) return <p role="status" className="panel-note">Account pending rewards are unavailable from the provider summary; page values remain limited to this allocation page.</p>;
  return null;
}

function TaskFamilyList({ buckets, selectedKey, onSelect, scopeLabel }: { buckets: TaskBucket[]; selectedKey: string | null; onSelect: (key: string) => void; scopeLabel: string }) {
  const knownTotal = buckets.every(bucket => bucket.amountMicros !== null) ? buckets.reduce((total, bucket) => total + (bucket.amountMicros ?? 0n), 0n) : null;
  return <div className="task-family-list" role="list" aria-label="Returned task families">
    {buckets.map(bucket => {
      const share = knownTotal && knownTotal > 0n && bucket.amountMicros !== null ? Number((bucket.amountMicros * 10000n) / knownTotal) / 100 : null;
      const shareLabel = share === null ? "Reward share unavailable" : `${share.toFixed(2)}% of ${scopeLabel}`;
      return <div role="listitem" key={bucket.key}><button type="button" className={`task-family-row${selectedKey === bucket.key ? " is-selected" : ""}`} aria-pressed={selectedKey === bucket.key} onClick={() => onSelect(bucket.key)} title={bucket.blurb}>
        <span className="task-family-marker" aria-hidden="true"><ListChecks size={15} /></span>
        <span className="min-w-0 flex-1"><strong>{bucket.label}{!bucket.known && <span className="task-family-flag">Unverified</span>}</strong><small>{bucket.scope === "discovered" ? "Found in reward history · totals pending" : `${bucket.allocationCount?.toLocaleString()} allocation${bucket.allocationCount === 1 ? "" : "s"}${bucket.scope === "account" ? " account-wide" : " on this page"}`}</small><span className="task-family-progress" role="img" aria-label={shareLabel}><i aria-hidden="true" style={share === null ? undefined : { width: `${Math.min(100, Math.max(4, share))}%` }} /></span></span>
        <b>{formatRewards(bucket.amountMicros)}</b>
      </button></div>;
    })}
  </div>;
}

function TaskResource({ identity, scopeKey, revision, onUnauthorized, page, onPageChange, query, onQueryChange, onLoadingChange, onRetry, retry, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: HistoryContext & AccountPendingProps & { scopeKey?: string; page: number; onPageChange: (page: number) => void; query: string; onQueryChange: (query: string) => void; onLoadingChange?: (loading: boolean) => void; onRetry: () => void; retry: number }) {
  const [result, setResult] = useState<Resource<RewardsHistory> | null>(null);
  const resultRef = useRef<Resource<RewardsHistory> | null>(null);
  resultRef.current = result;
  const [familyResult, setFamilyResult] = useState<Resource<TaskFamilyTotals> | null>(null);
  const [discovered, setDiscovered] = useState<{ identity: string; families: TaskFamily[] } | null>(null);
  const familyRef = useRef<Resource<TaskFamilyTotals> | null>(null);
  familyRef.current = familyResult;
  // Revision/retry revalidate the same account/page entry. Keeping them out of
  // the resource identity lets route changes reuse a settled page while the
  // session scope still prevents another account from seeing it.
  const resourceKey = `${identity}:tasks:${page}`;
  const cacheKey = `tasks:${identity}:${page}`;
  const readScope = scopeKey ?? identity;
  // The account-wide family walk reads a lifetime of allocations, so it runs as
  // its own incremental read beside the page: the page paints and stays usable
  // from its own read, and the family card upgrades to account-wide totals only
  // when the walk reports itself complete. It is keyed by account, not by page,
  // so paging the records does not restart it.
  const familyResourceKey = `${identity}:tasks-families`;
  useEffect(() => {
    const stop = startResourceRead(resourceKey, signal => getRewardsAllocations(page, undefined, signal), value => {
      setResult(value);
      onLoadingChange?.(value.loading);
    }, onUnauthorized, { previous: resultRef.current, cacheKey, scopeKey: readScope });
    return () => {
      stop();
      onLoadingChange?.(false);
    };
  }, [cacheKey, onLoadingChange, onUnauthorized, page, readScope, resourceKey, revision, retry]);
  useEffect(() => {
    const stop = startResourceRead(familyResourceKey, signal => getTaskFamilyTotals(undefined, signal, families => setDiscovered({ identity: familyResourceKey, families })), setFamilyResult, onUnauthorized, { previous: familyRef.current, cacheKey: `tasks-families:${identity}`, scopeKey: readScope });
    return () => stop();
  }, [familyResourceKey, identity, onUnauthorized, readScope, revision, retry]);
  const current = result?.identity === resourceKey ? result : null;
  const familyScan = familyResult?.identity === familyResourceKey ? familyResult : null;
  if (!current || current.loading) return <Card role="status" className="table-panel"><CardContent className="flex min-h-40 items-center gap-3 text-sm text-[var(--text-muted)]"><RefreshCw size={16} className="animate-spin" aria-hidden="true" />Loading provider allocation records…</CardContent></Card>;
  if (current.error || !current.data) return <TaskUnavailableState error={current.error} onRetry={onRetry} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
  return <TaskAllocationView data={current.data} page={page} onPageChange={onPageChange} query={query} onQueryChange={onQueryChange} partial={current.partial} familyScan={familyScan} discoveredFamilies={discovered?.identity === familyResourceKey ? discovered.families : []} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}

function TaskUnavailableState({ error, onRetry, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading, accountPendingError, accountPendingPartial }: AccountPendingProps & { error: string | null; onRetry: () => void }) {
  return <div className="space-y-5">
    <AccountPendingBanner accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />
    <div role="alert" className="state-callout flex flex-wrap items-center justify-between gap-4 p-4 text-sm leading-6"><span>{error ?? "Task allocation records are unavailable."}</span><Button variant="outline" size="sm" onClick={onRetry}><RefreshCw size={14} aria-hidden="true" />Retry allocation records</Button></div>
    <MetricStrip label="Task allocation availability" items={[
      { label: "Allocations loaded", value: "—", details: ["Provider read unavailable"] },
      { label: "Reward value", value: "—", details: ["No safe total returned"] },
      { label: "Task families", value: "—", details: ["No labels returned"] },
    ]} />
    <Card className="task-ops-panel">
      <CardHeader><CardTitle>Task families</CardTitle><p className="panel-note mt-1">This view groups provider-reported task allocations after the account read succeeds.</p></CardHeader>
      <CardContent><div className="coverage-callout"><Info size={16} aria-hidden="true" /><div><strong>Task analytics is waiting for the allocation read</strong><p>NodeHub cannot calculate task totals, progress, or rankings from the daily reward summary. Refresh this page after the provider allocation endpoint responds.</p></div></div></CardContent>
    </Card>
    <Card className="table-panel">
      <CardHeader><CardTitle>Allocation records</CardTitle><p className="panel-note mt-1">No provider rows were returned for this account request.</p></CardHeader>
      <CardContent><div className="message-empty-state"><span className="message-empty-icon"><ListChecks size={20} aria-hidden="true" /></span><div><h3>Allocation records unavailable</h3><p>There is no safe task table to render yet. A retry will re-read the same account-scoped contract without inventing empty activity.</p></div></div></CardContent>
    </Card>
    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Aggregate task analytics is intentionally gated</strong><p>Calls-per-task, a task ranking by calls, and task trends remain disabled until an upstream per-task aggregate contract is verified. The allocation records below stay page-scoped.</p></div></div>
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare returned uptime and reward performance." }]} />
  </div>;
}

export function TaskAllocationView({ data, page, onPageChange, query = "", onQueryChange = () => {}, partial, familyScan = null, discoveredFamilies = [], accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: AccountPendingProps & { data: RewardsHistory; page: number; onPageChange: (page: number) => void; query?: string; onQueryChange?: (query: string) => void; partial: boolean; familyScan?: Resource<TaskFamilyTotals> | null; discoveredFamilies?: TaskFamily[] }) {
  const rows = data.allocations ?? [];
  const observedAt = Date.now();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleRows = useMemo(() => rows.filter(row => !normalizedQuery || [row.taskKey, row.description, row.type].some(value => value?.toLocaleLowerCase().includes(normalizedQuery))), [normalizedQuery, rows]);
  const pageBuckets = useMemo<TaskBucket[]>(() => {
    const byKey = new Map<string, RewardAllocation[]>();
    for (const row of visibleRows) {
      // The provider's own discriminator is `taskKey`. A row without one is the
      // baseline Extended Telemetry family, so a null key groups a row instead
      // of dropping it, the same way the provider's client resolves it.
      const key = taskFamily(row.taskKey).key;
      const bucketRows = byKey.get(key) ?? [];
      bucketRows.push(row);
      byKey.set(key, bucketRows);
    }
    return [...byKey.entries()].map(([key, bucketRows]) => {
      const family = taskFamily(key);
      return { key, label: family.label, blurb: family.blurb, known: family.known, isTelemetry: family.isTelemetry, allocationCount: bucketRows.length, licenseCount: null, rows: bucketRows, amountMicros: parseAmount(bucketRows), scope: "page" as const };
    }).sort((a, b) => a.label.localeCompare(b.label));
  }, [visibleRows]);
  // The account-wide walk is its own read. Until it reports itself complete the
  // card states plainly that it is the loaded page; when it lands, the family
  // list and the selected-family panel switch to the account totals and drop the
  // page-scoped caveat. It never mixes the two: a page row and a walked total for
  // the same family are different measurements.
  const accountTotals = familyScan?.data ?? null;
  const accountWide = accountTotals !== null;
  const buckets = useMemo<TaskBucket[]>(() => {
    if (!accountTotals) {
      const byKey = new Map<string, TaskBucket>(pageBuckets.map(bucket => [bucket.key, bucket]));
      for (const family of discoveredFamilies) if (!byKey.has(family.key)) byKey.set(family.key, { ...family, allocationCount: null, licenseCount: null, rows: [], amountMicros: null, scope: "discovered" });
      return [...byKey.values()].sort((a, b) => a.key === CLI_TASK_KEY ? -1 : b.key === CLI_TASK_KEY ? 1 : a.label.localeCompare(b.label));
    }
    return accountTotals.families.map(total => ({
      key: total.family.key,
      label: total.family.label,
      blurb: total.family.blurb,
      known: total.family.known,
      isTelemetry: total.family.isTelemetry,
      allocationCount: total.allocationCount,
      licenseCount: total.licenseCount,
      rows: [],
      amountMicros: total.totalMicros,
      scope: "account" as const,
    }));
  }, [accountTotals, discoveredFamilies, pageBuckets]);
  const familiesEmpty = buckets.length === 0;
  // A family list is empty only when there are no rows, account-wide or on the
  // page. Caller ID Testing leads when the account holds it, the same default the
  // provider's client picks.
  const defaultKey = buckets.find(bucket => bucket.key === CLI_TASK_KEY)?.key ?? buckets[0]?.key ?? null;
  const activeKey = selectedKey && buckets.some(bucket => bucket.key === selectedKey) ? selectedKey : defaultKey;
  const selectedBucket = buckets.find(bucket => bucket.key === activeKey);
  const loadedAmount = parseAmount(visibleRows);
  const pendingRows = useMemo(() => rows.filter(row => isPendingUnlock(row.availableAt, observedAt)), [observedAt, rows]);
  const pendingAmount = parseAmount(pendingRows);
  const nextUnlockAt = pendingRows.map(row => unlockLabel(row, observedAt)).filter((value): value is string => value !== null).sort()[0] ?? null;
  const exportRows = () => {
    downloadCsv(`nodehub-task-allocations-page-${page}.csv`, ["created_at", "task_key", "description", "type", "amount", "status"], visibleRows.map(row => [row.createdAt, row.taskKey ?? "", row.description ?? "", row.type, row.amountMicros ?? "", taskAllocationStatus(row, observedAt)]));
  };
  return <div className="space-y-5">
    {partial && <div role="status" className="state-callout p-4 text-sm">Some allocation sources were unavailable. This page shows only the provider rows that loaded successfully.</div>}
    <AccountPendingBanner accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />
    <MetricStrip label="Task allocation page summary" items={[
      { label: "Allocations loaded", value: count(rows.length), details: [data.pagination?.totalCount == null ? "Page-scoped records" : `${data.pagination.totalCount.toLocaleString()} reported total`] },
      { label: "Reward value loaded", value: formatRewards(loadedAmount), details: ["Known amounts only"] },
      { label: "Task families", value: familiesEmpty ? "0" : count(buckets.length), details: [accountWide ? "Distinct families across the walk" : discoveredFamilies.length ? "Observed in reward history and this page" : familiesEmpty ? "No families match this filter" : "Distinct families on this page"] },
      { label: "Pending unlocks", value: pendingRows.length ? formatRewards(pendingAmount) : "0", details: [pendingRows.length ? `${pendingRows.length.toLocaleString()} on this page` : "None on this page"] },
    ]} />

    {pendingRows.length > 0 && <div role="status" className="state-callout flex flex-wrap items-start gap-3 p-4 text-sm leading-6"><LockKeyhole size={16} className="mt-1 shrink-0" aria-hidden="true" /><div><strong>Pending unlocks on this page</strong><p>{pendingRows.length.toLocaleString()} provider allocation{pendingRows.length === 1 ? "" : "s"} total {formatRewards(pendingAmount)} in known earned rewards. {nextUnlockAt && <>Next unlock: {unlockDayLabel(nextUnlockAt) ?? "provider-reported date unavailable"}. </>}Extended Telemetry rewards can unlock later; these returned rewards count toward earned totals but remain unavailable until the provider-reported unlock.</p></div></div>}

    <Card className="task-ops-panel">
      <CardHeader className="task-ops-header"><div><CardTitle>Task families</CardTitle><p className="panel-note mt-1">{accountWide ? `Provider-reported task families across the account's allocation history. ${taskFamilyCoverageLabel(accountTotals)} through ${formatTimestampUtc(accountTotals.fetchedAt)} UTC.` : "Provider-reported task families from the loaded page and reward history. A row the provider leaves unlabelled is Extended Telemetry. History families show totals only after a complete scan."}</p>{!accountWide && <p role="status" className="panel-note mt-1">{familyScan?.loading ? "Checking the full reward history for other task families…" : familyScan?.error || familyScan?.missing.length ? "The full reward history scan stopped. Families already found are shown without totals; refresh to try again." : "Checking the full reward history for other task families…"}</p>}</div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!visibleRows.length} onClick={exportRows}><Download size={14} aria-hidden="true" />Export page</Button></div></CardHeader>
      <CardContent>
        {familiesEmpty ? <div className="message-empty-state" role="status"><span className="message-empty-icon"><Search size={20} aria-hidden="true" /></span><div><h3>{accountWide ? "No task families in the walked history" : "No task families match this filter"}</h3><p>{accountWide ? `The walk read ${accountTotals.allocationCount.toLocaleString()} allocation${accountTotals.allocationCount === 1 ? "" : "s"} and found no task labels to group.` : "Clear the allocation filter to see the returned task families again."}</p></div></div> : <div className="task-family-layout"><div><TaskFamilyList buckets={buckets} selectedKey={activeKey} onSelect={setSelectedKey} scopeLabel={accountWide ? "account-wide loaded rewards" : "known page rewards"} /></div><div className="task-battle-panel">{selectedBucket ? <><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="metric-label">Selected task family</p><h3 className="mt-2 text-lg font-semibold text-[var(--text-strong)]">{selectedBucket.label}</h3><p className="panel-note mt-1">{selectedBucket.blurb}</p></div><Badge variant={selectedBucket.known ? "info" : "muted"}>{selectedBucket.known ? accountWide ? "Account-wide" : selectedBucket.scope === "discovered" ? "History sample" : "Page sample" : "Unverified family"}</Badge></div><dl className="task-detail-grid mt-5"><div><dt className="metric-label">Rewards</dt><dd>{formatRewards(selectedBucket.amountMicros)}</dd></div><div><dt className="metric-label">Allocations</dt><dd>{selectedBucket.allocationCount == null ? "—" : selectedBucket.allocationCount.toLocaleString()}</dd></div>{accountWide ? <div><dt className="metric-label">Licenses</dt><dd>{selectedBucket.licenseCount == null ? "—" : selectedBucket.licenseCount.toLocaleString()}</dd></div> : <div><dt className="metric-label">Latest record</dt><dd>{selectedBucket.scope === "discovered" ? "—" : formatDate(selectedBucket.rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.createdAt)}</dd></div>}</dl><p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">{accountWide ? `${taskFamilyCoverageLabel(accountTotals)} through ${formatTimestampUtc(accountTotals.fetchedAt)} UTC. Rewards, allocations, and licenses are provider-reported totals from the account's own rows; a calls-per-task metric or a task ranking by calls needs an upstream aggregate contract NodeHub does not have.` : selectedBucket.scope === "discovered" ? "This family was observed in the provider reward history. Its totals remain unavailable until the full allocation walk completes." : "This split is a view of the loaded allocation page, not a whole-account ranking. A complete task battle, calls-per-task metric, or licenses-per-task metric needs an upstream aggregate contract."}</p></> : <p className="text-sm text-[var(--text-muted)]">{accountWide ? "Select a task family to inspect its account-wide totals." : "Select a returned task family to inspect its page-scoped records."}</p>}</div></div>}
      </CardContent>
    </Card>

    <Card className="table-panel"><CardHeader className="gap-3"><div><CardTitle>Allocation records</CardTitle><p className="panel-note mt-1">Page {page} · provider allocation fields are shown as returned; no account-wide task ranking is implied.</p></div><label className="chart-control-label max-w-xl"><span>Filter loaded records</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task, description, or type" value={query} onChange={event => onQueryChange(event.target.value)} /></label></CardHeader><CardContent><DataTable label="Task allocation records" headers={["Created", "Task label", "Type", "Rewards", "Status"]} rows={visibleRows.map(row => { const status = taskAllocationStatus(row, observedAt); const unlock = unlockLabel(row, observedAt); return [formatDate(row.createdAt), allocationRecordLabel(row), row.type || "Not reported", formatRewards(row.amountMicros), <span className="flex flex-col items-start gap-1"><Badge variant={allocationTone(status)}>{status}</Badge>{unlock && <span className="text-[11px] text-[var(--text-muted)]">Unlocks {unlockDayLabel(unlock) ?? "date unavailable"}</span>}</span>]; })} empty={rows.length ? "No allocation records match this filter." : "No allocation records returned on this page."} /><nav aria-label="Task allocations pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span aria-live="polite">Page {page}{data.pagination?.returnedCount != null ? ` · ${data.pagination.returnedCount.toLocaleString()} returned` : ""}{data.pagination?.totalCount != null ? ` · ${data.pagination.totalCount.toLocaleString()} total` : ""}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={!data.pagination?.nextPage || data.pagination.unavailable} onClick={() => { if (data.pagination?.nextPage) onPageChange(data.pagination.nextPage); }}>Next</Button></div></nav></CardContent></Card>
    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Aggregate task analytics is intentionally gated</strong><p>Account-wide allocation counts, reward totals, and distinct license counts come from the bounded allocation walk. Calls-per-task, a task ranking by calls, and task trends stay gated: the verified read contract returns allocation rows, not an upstream per-task aggregate.</p></div></div>
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the real account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare per-license uptime and reward performance." }]} />
  </div>;
}

export function TasksWorkspace({ identity, scopeKey, revision, onUnauthorized, onLoadingChange, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: HistoryContext & AccountPendingProps & { scopeKey?: string; onLoadingChange?: (loading: boolean) => void }) {
  const [viewState, setViewState] = useState<TasksViewState>(() => parseTasksViewState());
  const [retry, setRetry] = useState(0);
  useEffect(() => { setViewState(parseTasksViewState()); setRetry(0); }, [identity, revision]);
  useEffect(() => {
    const sync = () => setViewState(parseTasksViewState());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const updateViewState = (patch: Partial<TasksViewState>) => {
    const next = { ...viewState, ...patch };
    setViewState(next);
    replaceTasksViewState(next);
  };
  return <TaskResource identity={identity} scopeKey={scopeKey} revision={revision} onUnauthorized={onUnauthorized} page={viewState.page} onPageChange={page => updateViewState({ page })} query={viewState.query} onQueryChange={query => updateViewState({ query, page: 1 })} onLoadingChange={onLoadingChange} onRetry={() => setRetry(value => value + 1)} retry={retry} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}
