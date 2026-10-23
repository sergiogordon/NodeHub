import { Download, Info, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getRewardsAllocations, type RewardAllocation, type RewardsHistory } from "../lib/bff-client";
import { formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { isPendingUnlock, taskAllocationStatus, unlockDayLabel, unlockLabel } from "../lib/task-allocation";
import { CLI_TASK_KEY, taskFamily, type TaskFamily } from "../lib/task-families";
import { getTaskFamilyTotals, taskFamilyCoverageLabel, type TaskFamilyTotals } from "../lib/task-families-scan";
import { parseTasksViewState, replaceTasksViewState, type TasksViewState } from "../lib/tasks-view-state";
import type { HistoryContext } from "./license-history";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { MetricStrip } from "./metric-strip";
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

function scopeBadge(bucket: TaskBucket, accountWide: boolean) {
  if (!bucket.known) return "Unverified family";
  if (accountWide || bucket.scope === "account") return "Account-wide";
  if (bucket.scope === "discovered") return "History sample";
  return "Page sample";
}

function TaskStatusLine({ accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false, pendingCount, pendingAmount, partial }: AccountPendingProps & { pendingCount: number; pendingAmount: bigint | null; partial: boolean }) {
  const hasAccountPending = hasPositiveMicros(accountPendingMicros);
  const notes: string[] = [];
  if (hasAccountPending) {
    notes.push(`The provider account summary reports ${formatRewards(accountPendingMicros)} in pending rewards. Delayed rewards such as Extended Telemetry count toward earned totals but remain unavailable to withdraw until the provider releases them.`);
    if (accountPendingFetchedAt) notes.push(`Account summary read ${formatTimestampUtc(accountPendingFetchedAt)} UTC.`);
    if (accountPendingPartial) notes.push("other account sources are partial");
    if (accountPendingError) notes.push("latest refresh failed; showing the prior read");
  }
  if (pendingCount > 0) notes.push("Extended Telemetry rewards can unlock later; these returned rewards count toward earned totals but remain unavailable until the provider-reported unlock.");
  if (partial) notes.push("Some allocation sources were unavailable. This page shows only the provider rows that loaded successfully.");
  const visible: string[] = [];
  if (hasAccountPending) visible.push(`Account pending rewards ${formatRewards(accountPendingMicros)}`);
  if (pendingCount > 0) visible.push(`Pending unlocks on this page · ${pendingCount.toLocaleString()} · ${formatRewards(pendingAmount)} in known earned rewards`);
  if (partial) visible.push("Some allocation sources were unavailable");
  if (!visible.length) {
    if (accountPendingLoading) return <p role="status" className="ops-status">Loading account pending rewards…</p>;
    if (accountPendingError) return <p role="status" className="ops-status">Account pending rewards are unavailable from the provider summary; page values remain limited to this allocation page.</p>;
    return null;
  }
  const warn = hasAccountPending || pendingCount > 0;
  return <p role="status" className={"ops-status" + (warn ? " ops-status-warn" : "")}>
    <span>{visible.join(" · ")}</span>
    <button type="button" className="tasks-info" aria-label="About pending rewards" title={notes.join(" ")}><Info size={14} aria-hidden="true" /></button>
  </p>;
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
  // from its own read, and the family chips upgrade to account-wide totals only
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
  if (!current || current.loading) return <p role="status" className="ops-status"><RefreshCw size={14} className="animate-spin" aria-hidden="true" />Loading provider allocation records…</p>;
  if (current.error || !current.data) return <TaskUnavailableState error={current.error} onRetry={onRetry} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
  return <TaskAllocationView data={current.data} page={page} onPageChange={onPageChange} query={query} onQueryChange={onQueryChange} partial={current.partial} familyScan={familyScan} discoveredFamilies={discovered?.identity === familyResourceKey ? discovered.families : []} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}

function TaskUnavailableState({ error, onRetry, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading, accountPendingError, accountPendingPartial }: AccountPendingProps & { error: string | null; onRetry: () => void }) {
  return <div className="tasks-workspace">
    <TaskStatusLine accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} pendingCount={0} pendingAmount={null} partial={false} />
    <div role="alert" className="ops-status"><span>{error ?? "Task allocation records are unavailable."}</span><Button variant="outline" size="sm" onClick={onRetry}><RefreshCw size={14} aria-hidden="true" />Retry allocation records</Button></div>
    <p className="ops-status">Task families stay hidden until the allocation read succeeds. Aggregate task analytics is intentionally gated.</p>
  </div>;
}

export function TaskAllocationView({ data, page, onPageChange, query = "", onQueryChange = () => {}, partial, familyScan = null, discoveredFamilies = [], accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: AccountPendingProps & { data: RewardsHistory; page: number; onPageChange: (page: number) => void; query?: string; onQueryChange?: (query: string) => void; partial: boolean; familyScan?: Resource<TaskFamilyTotals> | null; discoveredFamilies?: TaskFamily[] }) {
  const rows = data.allocations ?? [];
  const observedAt = Date.now();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const pageBuckets = useMemo<TaskBucket[]>(() => {
    const byKey = new Map<string, RewardAllocation[]>();
    for (const row of rows) {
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
  }, [rows]);
  // The account-wide walk is its own read. Until it reports itself complete the
  // chips state plainly that they are the loaded page; when it lands, the family
  // list switches to the account totals and drops the page-scoped caveat. It
  // never mixes the two: a page row and a walked total for the same family are
  // different measurements.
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
  const activeKey = selectedKey && buckets.some(bucket => bucket.key === selectedKey) ? selectedKey : null;
  const selectedBucket = buckets.find(bucket => bucket.key === activeKey) ?? null;
  const visibleRows = useMemo(() => rows.filter(row => {
    const familyKey = taskFamily(row.taskKey).key;
    if (activeKey && familyKey !== activeKey) return false;
    return !normalizedQuery || [row.taskKey, row.description, row.type, taskFamily(row.taskKey).label].some(value => value?.toLocaleLowerCase().includes(normalizedQuery));
  }), [activeKey, normalizedQuery, rows]);
  const familiesEmpty = buckets.length === 0;
  const loadedAmount = parseAmount(rows);
  const pendingRows = useMemo(() => rows.filter(row => isPendingUnlock(row.availableAt, observedAt)), [observedAt, rows]);
  const pendingAmount = parseAmount(pendingRows);
  const nextUnlockAt = pendingRows.map(row => unlockLabel(row, observedAt)).filter((value): value is string => value !== null).sort()[0] ?? null;
  const exportRows = () => {
    downloadCsv(`nodehub-task-allocations-page-${page}.csv`, ["created_at", "task_key", "description", "type", "amount", "status"], visibleRows.map(row => [row.createdAt, row.taskKey ?? "", row.description ?? "", row.type, row.amountMicros ?? "", taskAllocationStatus(row, observedAt)]));
  };
  const scanNote = !accountWide
    ? familyScan?.loading
      ? "Checking the full reward history for other task families…"
      : familyScan?.error || familyScan?.missing.length
        ? "The full reward history scan stopped. Families already found are shown without totals; refresh to try again."
        : discoveredFamilies.length
          ? "Checking the full reward history for other task families…"
          : null
    : null;
  return <div className="tasks-workspace">
    <MetricStrip className="stat-rail-dense" label="Task allocation summary" items={[
      { label: "Allocations loaded", value: count(rows.length), details: [data.pagination?.totalCount == null ? "Page-scoped records" : `${data.pagination.totalCount.toLocaleString()} reported total`] },
      { label: "Reward value loaded", value: formatRewards(loadedAmount) },
      { label: "Task families", value: familiesEmpty ? "0" : count(buckets.length), details: [accountWide ? "Distinct families across the walk" : "Distinct families on this page"] },
      { label: "Pending unlocks", value: pendingRows.length ? formatRewards(pendingAmount) : "0", details: [pendingRows.length ? `${pendingRows.length.toLocaleString()} on this page` : "None on this page"] },
    ]} />
    <TaskStatusLine accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} pendingCount={pendingRows.length} pendingAmount={pendingAmount} partial={partial} />
    {scanNote && <p role="status" className="ops-status">{scanNote}</p>}

    <div className="tasks-toolbar">
      <div className="tasks-family-chips" role="group" aria-label="Task families">
        <button type="button" className={"tasks-family-chip" + (activeKey === null ? " is-selected" : "")} aria-pressed={activeKey === null} onClick={() => setSelectedKey(null)}>All</button>
        {buckets.map(bucket => {
          const badge = scopeBadge(bucket, accountWide);
          const countLabel = bucket.scope === "discovered" ? "Found in reward history" : bucket.allocationCount == null ? "" : `${bucket.allocationCount.toLocaleString()} · ${formatRewards(bucket.amountMicros)}`;
          const detail = bucket.scope === "discovered"
            ? `${bucket.blurb} Found in reward history. History sample. This family was observed in the provider reward history. Its totals remain unavailable until the full allocation walk completes.`
            : `${bucket.blurb} ${badge}. ${countLabel}`;
          return <button type="button" key={bucket.key} className={"tasks-family-chip" + (activeKey === bucket.key ? " is-selected" : "")} aria-pressed={activeKey === bucket.key} title={detail} onClick={() => setSelectedKey(current => current === bucket.key ? null : bucket.key)}>
            <span>{bucket.label}</span>
            <Badge variant={bucket.known ? "info" : "muted"}>{badge}</Badge>
            {bucket.scope === "discovered" && <span className="sr-only">Found in reward history</span>}
          </button>;
        })}
      </div>
      <div className="tasks-toolbar-actions">
        <label className="tasks-search"><span className="sr-only">Filter loaded records</span><Search size={14} aria-hidden="true" /><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task, description, or type" value={query} onChange={event => onQueryChange(event.target.value)} /></label>
        <Button variant="outline" size="sm" disabled={!visibleRows.length} onClick={exportRows}><Download size={14} aria-hidden="true" />Export page</Button>
        <button type="button" className="tasks-info" aria-label="Aggregate task analytics is intentionally gated" title="Account-wide allocation counts, reward totals, and distinct license counts come from the bounded allocation walk. Calls-per-task, a task ranking by calls, and task trends stay gated: the verified read contract returns allocation rows, not an upstream per-task aggregate."><Info size={14} aria-hidden="true" /></button>
      </div>
    </div>

    {selectedBucket && <p className="tasks-family-detail">
      <strong>{selectedBucket.label}</strong>
      <span>{selectedBucket.blurb}</span>
      <span>{formatRewards(selectedBucket.amountMicros)} · {selectedBucket.allocationCount == null ? "—" : `${selectedBucket.allocationCount.toLocaleString()} allocations`}{accountWide && selectedBucket.licenseCount != null ? ` · ${selectedBucket.licenseCount.toLocaleString()} licenses` : ""}{selectedBucket.scope === "page" && selectedBucket.rows[0] ? ` · latest ${formatDate(selectedBucket.rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.createdAt)}` : ""}</span>
      <span className="panel-note">{accountWide && accountTotals ? `${taskFamilyCoverageLabel(accountTotals)} through ${formatTimestampUtc(accountTotals.fetchedAt)} UTC.` : selectedBucket.scope === "discovered" ? "Totals remain unavailable until the allocation walk completes." : "Page sample of the loaded allocation page."}</span>
    </p>}
    {familiesEmpty && <p role="status" className="ops-status">{accountWide && accountTotals ? `No task families in the walked history. The walk read ${accountTotals.allocationCount.toLocaleString()} allocations and found no task labels to group.` : "No task families match this filter."}</p>}

    <div className="tasks-table-wrap">
      <DataTable label="Task allocation records" headers={["Created", "Task label", "Type", "Rewards", "Status"]} rows={visibleRows.map(row => { const status = taskAllocationStatus(row, observedAt); const unlock = unlockLabel(row, observedAt); return [formatDate(row.createdAt), allocationRecordLabel(row), row.type || "Not reported", formatRewards(row.amountMicros), <span className="flex flex-col items-start gap-1"><Badge variant={allocationTone(status)}>{status}</Badge>{unlock && <span className="text-[11px] text-[var(--text-muted)]">Unlocks {unlockDayLabel(unlock) ?? "date unavailable"}</span>}</span>]; })} empty={rows.length ? "No allocation records match this filter." : "No allocation records returned on this page."} />
    </div>
    <nav aria-label="Task allocations pagination" className="tasks-pager">
      <span aria-live="polite">Page {page}{data.pagination?.returnedCount != null ? ` · ${data.pagination.returnedCount.toLocaleString()} returned` : ""}{data.pagination?.totalCount != null ? ` · ${data.pagination.totalCount.toLocaleString()} total` : ""}{nextUnlockAt ? ` · next unlock ${unlockDayLabel(nextUnlockAt) ?? "date unavailable"}` : ""}</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={!data.pagination?.nextPage || data.pagination.unavailable} onClick={() => { if (data.pagination?.nextPage) onPageChange(data.pagination.nextPage); }}>Next</Button>
      </div>
    </nav>
    <p className="tasks-links"><a href="#/rewards">Review reward history</a><a href="#/nodes">Inspect license history</a></p>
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
  // Search filters the loaded page. It must not reset the page, or every
  // keystroke refetches rewards_get_allocations from the start.
  return <TaskResource identity={identity} scopeKey={scopeKey} revision={revision} onUnauthorized={onUnauthorized} page={viewState.page} onPageChange={page => updateViewState({ page })} query={viewState.query} onQueryChange={query => updateViewState({ query })} onLoadingChange={onLoadingChange} onRetry={() => setRetry(value => value + 1)} retry={retry} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}
