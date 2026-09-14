import { Download, Info, ListChecks, LockKeyhole, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getRewardsAllocations, type RewardAllocation, type RewardsHistory } from "../lib/bff-client";
import { formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

type TaskBucket = {
  key: string;
  label: string;
  rows: RewardAllocation[];
  amountMicros: bigint | null;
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

function allocationStatus(row: RewardAllocation) {
  if (row.completedAt) return "Completed";
  if (row.availableAt) return "Available";
  return "Pending";
}

function allocationTone(status: string): "success" | "warning" | "info" {
  return status === "Completed" ? "success" : status === "Pending" ? "warning" : "info";
}

function TaskFamilyList({ buckets, selectedKey, onSelect }: { buckets: TaskBucket[]; selectedKey: string | null; onSelect: (key: string) => void }) {
  const knownTotal = buckets.every(bucket => bucket.amountMicros !== null) ? buckets.reduce((total, bucket) => total + (bucket.amountMicros ?? 0n), 0n) : null;
  return <div className="task-family-list" role="list" aria-label="Returned task labels">
    {buckets.map(bucket => {
      const share = knownTotal && knownTotal > 0n && bucket.amountMicros !== null ? Number((bucket.amountMicros * 10000n) / knownTotal) / 100 : null;
      return <div role="listitem" key={bucket.key}><button type="button" className={`task-family-row${selectedKey === bucket.key ? " is-selected" : ""}`} aria-pressed={selectedKey === bucket.key} onClick={() => onSelect(bucket.key)}>
        <span className="task-family-marker" aria-hidden="true"><ListChecks size={15} /></span>
        <span className="min-w-0 flex-1"><strong>{bucket.label}</strong><small>{bucket.rows.length.toLocaleString()} allocation{bucket.rows.length === 1 ? "" : "s"} on this page</small><span className="task-family-progress"><i style={share === null ? undefined : { width: `${Math.min(100, Math.max(4, share))}%` }} /></span></span>
        <b>{formatRewards(bucket.amountMicros)}</b>
      </button></div>;
    })}
  </div>;
}

function TaskResource({ identity, revision, onUnauthorized, page, onPageChange, onLoadingChange, onRetry, retry }: HistoryContext & { page: number; onPageChange: (page: number) => void; onLoadingChange?: (loading: boolean) => void; onRetry: () => void; retry: number }) {
  const [result, setResult] = useState<Resource<RewardsHistory> | null>(null);
  const resourceKey = `${identity}:tasks:${revision}:${page}:${retry}`;
  useEffect(() => {
    const stop = startResourceRead(resourceKey, signal => getRewardsAllocations(page, undefined, signal), value => {
      setResult(value);
      onLoadingChange?.(value.loading);
    }, onUnauthorized);
    return () => {
      stop();
      onLoadingChange?.(false);
    };
  }, [resourceKey, page, onUnauthorized, onLoadingChange]);
  const current = result?.identity === resourceKey ? result : null;
  if (!current || current.loading) return <Card role="status" className="table-panel"><CardContent className="flex min-h-40 items-center gap-3 text-sm text-[var(--text-muted)]"><RefreshCw size={16} className="animate-spin" aria-hidden="true" />Loading provider allocation records…</CardContent></Card>;
  if (current.error || !current.data) return <TaskUnavailableState error={current.error} onRetry={onRetry} />;
  return <TaskAllocationView data={current.data} page={page} onPageChange={onPageChange} partial={current.partial} />;
}

function TaskUnavailableState({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return <div className="space-y-5">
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
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare returned uptime and reward performance." }, { label: "Enable task aggregate analytics", detail: "Waiting for a verified upstream aggregate contract and readback.", disabled: true }]} />
  </div>;
}

export function TaskAllocationView({ data, page, onPageChange, partial }: { data: RewardsHistory; page: number; onPageChange: (page: number) => void; partial: boolean }) {
  const rows = data.allocations ?? [];
  const [query, setQuery] = useState("");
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
  const taskFieldsAvailable = buckets.length > 0;
  const activeKey = selectedKey && buckets.some(bucket => bucket.key === selectedKey) ? selectedKey : buckets[0]?.key ?? null;
  const selectedBucket = buckets.find(bucket => bucket.key === activeKey);
  const loadedAmount = parseAmount(visibleRows);
  const exportRows = () => {
    const csv = [["created_at", "task_key", "description", "type", "amount", "status"], ...visibleRows.map(row => [row.createdAt, row.taskKey ?? "", row.description ?? "", row.type, row.amountMicros ?? "", allocationStatus(row)])].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `nodehub-task-allocations-page-${page}.csv`; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return <div className="space-y-5">
    {partial && <div role="status" className="state-callout p-4 text-sm">Some allocation sources were unavailable. This page shows only the provider rows that loaded successfully.</div>}
    <MetricStrip label="Task allocation page summary" items={[
      { label: "Allocations loaded", value: count(rows.length), details: [data.pagination?.totalCount == null ? "Page-scoped records" : `${data.pagination.totalCount.toLocaleString()} reported total`] },
      { label: "Reward value loaded", value: formatRewards(loadedAmount), details: ["Known amounts only"] },
      { label: "Task labels", value: taskFieldsAvailable ? count(buckets.length) : "—", details: [taskFieldsAvailable ? "Distinct labels on this page" : "Not returned"] },
    ]} />

    <Card className="task-ops-panel">
      <CardHeader className="task-ops-header"><div><CardTitle>Task families</CardTitle><p className="panel-note mt-1">Provider-reported task labels grouped only within the currently loaded allocation page.</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!visibleRows.length} onClick={exportRows}><Download size={14} aria-hidden="true" />Export page</Button></div></CardHeader>
      <CardContent>
        {!taskFieldsAvailable ? <div className="coverage-callout"><Info size={16} aria-hidden="true" /><div><strong>Task-family totals are unavailable</strong><p>Unetwork returned allocation rows without a task key or description on this page. NodeHub does not infer families from the allocation type or daily totals.</p></div></div> : <div className="task-family-layout"><div><TaskFamilyList buckets={buckets} selectedKey={activeKey} onSelect={setSelectedKey} /></div><div className="task-battle-panel">{selectedBucket ? <><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="metric-label">Selected task label</p><h3 className="mt-2 text-lg font-semibold text-[var(--text-strong)]">{selectedBucket.label}</h3></div><Badge variant="info">Page sample</Badge></div><dl className="task-detail-grid mt-5"><div><dt className="metric-label">Rewards loaded</dt><dd>{formatRewards(selectedBucket.amountMicros)}</dd></div><div><dt className="metric-label">Allocations</dt><dd>{selectedBucket.rows.length.toLocaleString()}</dd></div><div><dt className="metric-label">Latest record</dt><dd>{formatDate(selectedBucket.rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.createdAt)}</dd></div></dl><p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">This split is a view of the loaded allocation page, not a whole-account ranking. A complete task battle, calls-per-task metric, or licenses-per-task metric needs an upstream aggregate contract.</p></> : <p className="text-sm text-[var(--text-muted)]">Select a returned task label to inspect its page-scoped records.</p>}</div></div>}
      </CardContent>
    </Card>

    <Card className="table-panel"><CardHeader className="gap-3"><div><CardTitle>Allocation records</CardTitle><p className="panel-note mt-1">Page {page} · provider allocation fields are shown as returned; no account-wide task ranking is implied.</p></div><label className="chart-control-label max-w-xl"><span>Filter loaded records</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task, description, or type" value={query} onChange={event => setQuery(event.target.value)} /></label></CardHeader><CardContent><DataTable label="Task allocation records" headers={["Created", "Task label", "Type", "Rewards", "Status"]} rows={visibleRows.map(row => [formatDate(row.createdAt), row.taskKey || row.description || "Not reported", row.type || "Not reported", formatRewards(row.amountMicros), <Badge variant={allocationTone(allocationStatus(row))}>{allocationStatus(row)}</Badge>])} empty={rows.length ? "No allocation records match this filter." : "No allocation records returned on this page."} /><nav aria-label="Task allocations pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span>Page {page}{data.pagination?.returnedCount != null ? ` · ${data.pagination.returnedCount.toLocaleString()} returned` : ""}{data.pagination?.totalCount != null ? ` · ${data.pagination.totalCount.toLocaleString()} total` : ""}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={!data.pagination?.nextPage || data.pagination.unavailable} onClick={() => { if (data.pagination?.nextPage) onPageChange(data.pagination.nextPage); }}>Next</Button></div></nav></CardContent></Card>
    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Aggregate task analytics is intentionally gated</strong><p>The verified read contract supports paged allocation records only. NodeHub will add calls, license counts, task trends, and full-account shares after the provider response and subject boundary are verified.</p></div></div>
    <WorkspaceActions title="Task actions" description="Keep task investigation connected to the real account views that can currently explain rewards." actions={[{ label: "Review reward history", href: "#/rewards", detail: "Open the full reward and payout workspace." }, { label: "Inspect license history", href: "#/nodes", detail: "Compare per-license uptime and reward performance." }, { label: "Enable task aggregate analytics", detail: "Waiting for a verified upstream aggregate contract and readback.", disabled: true }]} />
  </div>;
}

export function TasksWorkspace({ identity, revision, onUnauthorized, onLoadingChange }: HistoryContext & { onLoadingChange?: (loading: boolean) => void }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  useEffect(() => { setPage(1); setRetry(0); }, [identity, revision]);
  return <TaskResource identity={identity} revision={revision} onUnauthorized={onUnauthorized} page={page} onPageChange={setPage} onLoadingChange={onLoadingChange} onRetry={() => setRetry(value => value + 1)} retry={retry} />;
}
