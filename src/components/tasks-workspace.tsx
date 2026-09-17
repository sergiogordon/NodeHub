import { Download, Info, ListChecks, LockKeyhole, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getRewardsAllocations, type RewardAllocation, type RewardsHistory } from "../lib/bff-client";
import { formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { isPendingUnlock, taskAllocationStatus, unlockDayLabel, unlockLabel } from "../lib/task-allocation";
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
  rows: RewardAllocation[];
  amountMicros: bigint | null;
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

function allocationLabel(row: RewardAllocation) {
  const taskKey = row.taskKey?.trim();
  if (taskKey) return taskKey;
  const description = row.description?.trim();
  return description || "Provider task label unavailable";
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

function TaskFamilyList({ buckets, selectedKey, onSelect }: { buckets: TaskBucket[]; selectedKey: string | null; onSelect: (key: string) => void }) {
  const knownTotal = buckets.every(bucket => bucket.amountMicros !== null) ? buckets.reduce((total, bucket) => total + (bucket.amountMicros ?? 0n), 0n) : null;
  return <div className="task-family-list" role="list" aria-label="Returned task labels">
    {buckets.map(bucket => {
      const share = knownTotal && knownTotal > 0n && bucket.amountMicros !== null ? Number((bucket.amountMicros * 10000n) / knownTotal) / 100 : null;
      const shareLabel = share === null ? "Reward share unavailable" : `${share.toFixed(2)}% of known page rewards`;
      return <div role="listitem" key={bucket.key}><button type="button" className={`task-family-row${selectedKey === bucket.key ? " is-selected" : ""}`} aria-pressed={selectedKey === bucket.key} onClick={() => onSelect(bucket.key)}>
        <span className="task-family-marker" aria-hidden="true"><ListChecks size={15} /></span>
        <span className="min-w-0 flex-1"><strong>{bucket.label}</strong><small>{bucket.rows.length.toLocaleString()} allocation{bucket.rows.length === 1 ? "" : "s"} on this page</small><span className="task-family-progress" role="img" aria-label={shareLabel}><i aria-hidden="true" style={share === null ? undefined : { width: `${Math.min(100, Math.max(4, share))}%` }} /></span></span>
        <b>{formatRewards(bucket.amountMicros)}</b>
      </button></div>;
    })}
  </div>;
}

function TaskResource({ identity, scopeKey, revision, onUnauthorized, page, onPageChange, query, onQueryChange, onLoadingChange, onRetry, retry, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: HistoryContext & AccountPendingProps & { scopeKey?: string; page: number; onPageChange: (page: number) => void; query: string; onQueryChange: (query: string) => void; onLoadingChange?: (loading: boolean) => void; onRetry: () => void; retry: number }) {
  const [result, setResult] = useState<Resource<RewardsHistory> | null>(null);
  const resultRef = useRef<Resource<RewardsHistory> | null>(null);
  resultRef.current = result;
  // Revision/retry revalidate the same account/page entry. Keeping them out of
  // the resource identity lets route changes reuse a settled page while the
  // session scope still prevents another account from seeing it.
  const resourceKey = `${identity}:tasks:${page}`;
  const cacheKey = `tasks:${identity}:${page}`;
  const readScope = scopeKey ?? identity;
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
  const current = result?.identity === resourceKey ? result : null;
  if (!current || current.loading) return <Card role="status" className="table-panel"><CardContent className="flex min-h-40 items-center gap-3 text-sm text-[var(--text-muted)]"><RefreshCw size={16} className="animate-spin" aria-hidden="true" />Loading provider allocation records…</CardContent></Card>;
  if (current.error || !current.data) return <TaskUnavailableState error={current.error} onRetry={onRetry} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
  return <TaskAllocationView data={current.data} page={page} onPageChange={onPageChange} query={query} onQueryChange={onQueryChange} partial={current.partial} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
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
    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Aggregate task analytics is intentionally gated</strong><p>Calls, license counts, task trends, and full-account shares remain disabled until the provider response and subject boundary are verified.</p></div></div>
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare returned uptime and reward performance." }]} />
    <p className="panel-note">Aggregate task analytics remains unavailable until the upstream response and account readback are verified.</p>
  </div>;
}

export function TaskAllocationView({ data, page, onPageChange, query = "", onQueryChange = () => {}, partial, accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: AccountPendingProps & { data: RewardsHistory; page: number; onPageChange: (page: number) => void; query?: string; onQueryChange?: (query: string) => void; partial: boolean }) {
  const rows = data.allocations ?? [];
  const observedAt = Date.now();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleRows = useMemo(() => rows.filter(row => !normalizedQuery || [row.taskKey, row.description, row.type].some(value => value?.toLocaleLowerCase().includes(normalizedQuery))), [normalizedQuery, rows]);
  const buckets = useMemo(() => {
    const byKey = new Map<string, RewardAllocation[]>();
    for (const row of visibleRows) {
      if (!row.taskKey && !row.description) continue;
      const key = allocationLabel(row);
      const bucketRows = byKey.get(key) ?? [];
      bucketRows.push(row);
      byKey.set(key, bucketRows);
    }
    return [...byKey.entries()].map(([key, bucketRows]) => ({ key, label: key, rows: bucketRows, amountMicros: parseAmount(bucketRows) })).sort((a, b) => a.label.localeCompare(b.label));
  }, [visibleRows]);
  const noMatches = rows.length > 0 && visibleRows.length === 0;
  const taskFieldsAvailable = buckets.length > 0;
  const labelsUnavailable = visibleRows.length > 0 && !taskFieldsAvailable;
  const activeKey = selectedKey && buckets.some(bucket => bucket.key === selectedKey) ? selectedKey : buckets[0]?.key ?? null;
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
      { label: "Task labels", value: noMatches ? "0" : taskFieldsAvailable ? count(buckets.length) : "—", details: [noMatches ? "No labels match this filter" : taskFieldsAvailable ? "Distinct labels on this page" : "Not returned"] },
      { label: "Pending unlocks", value: pendingRows.length ? formatRewards(pendingAmount) : "0", details: [pendingRows.length ? `${pendingRows.length.toLocaleString()} on this page` : "None on this page"] },
    ]} />

    {pendingRows.length > 0 && <div role="status" className="state-callout flex flex-wrap items-start gap-3 p-4 text-sm leading-6"><LockKeyhole size={16} className="mt-1 shrink-0" aria-hidden="true" /><div><strong>Pending unlocks on this page</strong><p>{pendingRows.length.toLocaleString()} provider allocation{pendingRows.length === 1 ? "" : "s"} total {formatRewards(pendingAmount)} in known earned rewards. {nextUnlockAt && <>Next unlock: {unlockDayLabel(nextUnlockAt) ?? "provider-reported date unavailable"}. </>}Extended Telemetry rewards can unlock later; these returned rewards count toward earned totals but remain unavailable until the provider-reported unlock.</p></div></div>}

    <Card className="task-ops-panel">
      <CardHeader className="task-ops-header"><div><CardTitle>Task families</CardTitle><p className="panel-note mt-1">Provider-reported task labels grouped only within the currently loaded allocation page.</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!visibleRows.length} onClick={exportRows}><Download size={14} aria-hidden="true" />Export page</Button></div></CardHeader>
      <CardContent>
        {noMatches ? <div className="message-empty-state" role="status"><span className="message-empty-icon"><Search size={20} aria-hidden="true" /></span><div><h3>No task labels match this filter</h3><p>Clear the allocation filter to see the returned task families again.</p></div></div> : labelsUnavailable ? <div className="coverage-callout"><Info size={16} aria-hidden="true" /><div><strong>Task-family totals are unavailable</strong><p>Unetwork returned allocation rows without a task key or description on this page. NodeHub does not infer families from the allocation type or daily totals.</p></div></div> : <div className="task-family-layout"><div><TaskFamilyList buckets={buckets} selectedKey={activeKey} onSelect={setSelectedKey} /></div><div className="task-battle-panel">{selectedBucket ? <><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="metric-label">Selected task label</p><h3 className="mt-2 text-lg font-semibold text-[var(--text-strong)]">{selectedBucket.label}</h3></div><Badge variant="info">Page sample</Badge></div><dl className="task-detail-grid mt-5"><div><dt className="metric-label">Rewards loaded</dt><dd>{formatRewards(selectedBucket.amountMicros)}</dd></div><div><dt className="metric-label">Allocations</dt><dd>{selectedBucket.rows.length.toLocaleString()}</dd></div><div><dt className="metric-label">Latest record</dt><dd>{formatDate(selectedBucket.rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.createdAt)}</dd></div></dl><p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">This split is a view of the loaded allocation page, not a whole-account ranking. A complete task battle, calls-per-task metric, or licenses-per-task metric needs an upstream aggregate contract.</p></> : <p className="text-sm text-[var(--text-muted)]">Select a returned task label to inspect its page-scoped records.</p>}</div></div>}
      </CardContent>
    </Card>

    <Card className="table-panel"><CardHeader className="gap-3"><div><CardTitle>Allocation records</CardTitle><p className="panel-note mt-1">Page {page} · provider allocation fields are shown as returned; no account-wide task ranking is implied.</p></div><label className="chart-control-label max-w-xl"><span>Filter loaded records</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task, description, or type" value={query} onChange={event => onQueryChange(event.target.value)} /></label></CardHeader><CardContent><DataTable label="Task allocation records" headers={["Created", "Task label", "Type", "Rewards", "Status"]} rows={visibleRows.map(row => { const status = taskAllocationStatus(row, observedAt); const unlock = unlockLabel(row, observedAt); return [formatDate(row.createdAt), row.taskKey || row.description || "Not reported", row.type || "Not reported", formatRewards(row.amountMicros), <span className="flex flex-col items-start gap-1"><Badge variant={allocationTone(status)}>{status}</Badge>{unlock && <span className="text-[11px] text-[var(--text-muted)]">Unlocks {unlockDayLabel(unlock) ?? "date unavailable"}</span>}</span>]; })} empty={rows.length ? "No allocation records match this filter." : "No allocation records returned on this page."} /><nav aria-label="Task allocations pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span aria-live="polite">Page {page}{data.pagination?.returnedCount != null ? ` · ${data.pagination.returnedCount.toLocaleString()} returned` : ""}{data.pagination?.totalCount != null ? ` · ${data.pagination.totalCount.toLocaleString()} total` : ""}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={!data.pagination?.nextPage || data.pagination.unavailable} onClick={() => { if (data.pagination?.nextPage) onPageChange(data.pagination.nextPage); }}>Next</Button></div></nav></CardContent></Card>
    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Aggregate task analytics is intentionally gated</strong><p>The verified read contract supports paged allocation records only. NodeHub will add calls, license counts, task trends, and full-account shares after the provider response and subject boundary are verified.</p></div></div>
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the real account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare per-license uptime and reward performance." }]} />
    <p className="panel-note">Aggregate task analytics remains unavailable until the upstream response and account readback are verified.</p>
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
