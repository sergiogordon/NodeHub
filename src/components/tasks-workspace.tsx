import { Download, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getRewardsAllocations, type RewardsHistory } from "../lib/bff-client";
import { formatDate, formatRewards, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { allocationUnlockStatus, unlockDayLabel, unlockLabel } from "../lib/task-allocation";
import { taskFamily } from "../lib/task-families";
import { getTaskFamilyTotals, type TaskFamilyTotal, type TaskFamilyTotals } from "../lib/task-families-scan";
import { parseTasksViewState, replaceTasksViewState, type TasksViewState } from "../lib/tasks-view-state";
import type { HistoryContext } from "./license-history";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { MetricStrip } from "./metric-strip";
import { downloadCsv } from "../lib/csv";

const LIST_PAGE_SIZE = 20;
const DAY_MS = 86_400_000;

type AccountPendingProps = {
  accountPendingMicros?: string | null;
  accountPendingFetchedAt?: string | null;
  accountPendingLoading?: boolean;
  accountPendingError?: string | null;
  accountPendingPartial?: boolean;
  recordedMicros?: string | null;
};

type StatusFilter = "all" | "completed" | "pending";
type RangeFilter = "7d" | "30d" | "all";

function shareLabel(part: bigint, whole: bigint) {
  if (whole === 0n) return "—";
  const hundredths = (part < 0n ? -part : part) * 10000n / (whole < 0n ? -whole : whole);
  const sign = (part < 0n) !== (whole < 0n) ? "−" : "";
  return `${sign}${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
}

function amountLabel(micros: string | null | undefined) {
  return formatRewardsUsd(micros);
}

function upLabel(micros: string | bigint | null | undefined) {
  const text = formatRewards(typeof micros === "bigint" ? micros.toString() : micros);
  return text === "—" ? text : `${text} UP`;
}

function inRange(createdAt: string, range: RangeFilter, now: number) {
  if (range === "all") return true;
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return false;
  const windowMs = range === "7d" ? 7 * DAY_MS : 30 * DAY_MS;
  return at >= now - windowMs && at <= now;
}

function TaskResource({ identity, scopeKey, revision, onUnauthorized, page, onPageChange, query, onQueryChange, onLoadingChange, onRetry, retry, recordedMicros, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: HistoryContext & AccountPendingProps & { scopeKey?: string; page: number; onPageChange: (page: number) => void; query: string; onQueryChange: (query: string) => void; onLoadingChange?: (loading: boolean) => void; onRetry: () => void; retry: number }) {
  const [result, setResult] = useState<Resource<RewardsHistory> | null>(null);
  const resultRef = useRef<Resource<RewardsHistory> | null>(null);
  resultRef.current = result;
  const [familyResult, setFamilyResult] = useState<Resource<TaskFamilyTotals> | null>(null);
  const familyRef = useRef<Resource<TaskFamilyTotals> | null>(null);
  familyRef.current = familyResult;
  const resourceKey = `${identity}:tasks:${page}`;
  const cacheKey = `tasks:${identity}:${page}`;
  const readScope = scopeKey ?? identity;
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
    const stop = startResourceRead(familyResourceKey, signal => getTaskFamilyTotals(undefined, signal), setFamilyResult, onUnauthorized, { previous: familyRef.current, cacheKey: `tasks-families:${identity}`, scopeKey: readScope });
    return () => stop();
  }, [familyResourceKey, identity, onUnauthorized, readScope, revision, retry]);
  const current = result?.identity === resourceKey ? result : null;
  const familyScan = familyResult?.identity === familyResourceKey ? familyResult : null;
  if (!current || current.loading) return <p role="status" className="ops-status"><RefreshCw size={14} className="animate-spin" aria-hidden="true" />Loading allocations…</p>;
  if (current.error || !current.data) return <div role="alert" className="ops-status"><span>{current.error ?? "Task allocation records are unavailable."}</span><Button variant="outline" size="sm" onClick={onRetry}><RefreshCw size={14} aria-hidden="true" />Retry allocation records</Button></div>;
  return <TaskAllocationView data={current.data} page={page} onPageChange={onPageChange} query={query} onQueryChange={onQueryChange} partial={current.partial} familyScan={familyScan} recordedMicros={recordedMicros} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}

export function TaskAllocationView({ data, page, onPageChange, query = "", onQueryChange = () => {}, partial, familyScan = null, recordedMicros = null, accountPendingMicros = null, accountPendingFetchedAt = null, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: AccountPendingProps & { data: RewardsHistory; page: number; onPageChange: (page: number) => void; query?: string; onQueryChange?: (query: string) => void; partial: boolean; familyScan?: Resource<TaskFamilyTotals> | null }) {
  const rows = data.allocations ?? [];
  const now = Date.now();
  const walk = familyScan?.data ?? null;
  const walkLoading = familyScan?.loading === true && walk === null;
  const providerPaged = Boolean(data.pagination?.nextPage) || page > 1;
  const [taskKey, setTaskKey] = useState<string>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [range, setRange] = useState<RangeFilter>("all");
  const [listPage, setListPage] = useState(1);
  const families = walk?.families ?? [];
  const walkedTotal = families.reduce((sum, family) => sum + family.totalMicros, 0n);
  const loadedNextUnlock = useMemo(() => {
    let earliest: string | null = null;
    for (const row of rows) {
      const unlock = unlockLabel(row, now);
      if (unlock && (earliest === null || unlock < earliest)) earliest = unlock;
    }
    return earliest;
  }, [now, rows]);
  const nextUnlock = walk?.nextUnlockAt ?? (providerPaged ? null : loadedNextUnlock);
  const filtered = useMemo(() => rows.filter(row => {
    const family = taskFamily(row.taskKey);
    if (taskKey !== "all" && family.key !== taskKey) return false;
    const rowStatus = allocationUnlockStatus(row, now);
    if (status === "pending" && rowStatus !== "Pending unlock") return false;
    if (status === "completed" && rowStatus !== "Completed") return false;
    if (!inRange(row.createdAt, range, now)) return false;
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return true;
    return [family.label, row.taskKey, row.licenseId, row.description, row.type].some(value => value?.toLocaleLowerCase().includes(needle));
  }), [now, query, range, rows, status, taskKey]);
  // A provider page stays in provider order. A complete loaded read is the
  // whole history, so the ledger leads with the newest createdAt.
  const ordered = useMemo(() => {
    if (providerPaged) return filtered;
    return filtered.slice().sort((left, right) => {
      const delta = Date.parse(right.createdAt) - Date.parse(left.createdAt);
      if (Number.isFinite(delta) && delta !== 0) return delta;
      return right.id.localeCompare(left.id);
    });
  }, [filtered, providerPaged]);
  const pageCount = Math.max(1, Math.ceil(ordered.length / LIST_PAGE_SIZE));
  const safeListPage = Math.min(listPage, pageCount);
  const pageRows = providerPaged ? ordered : ordered.slice((safeListPage - 1) * LIST_PAGE_SIZE, safeListPage * LIST_PAGE_SIZE);
  useEffect(() => { setListPage(1); }, [query, range, status, taskKey]);
  const exportRows = () => {
    downloadCsv(`nodehub-task-allocations.csv`, ["created_at", "task_key", "task", "license_id", "amount_micros", "amount_up", "amount_usd", "status", "unlocks"], ordered.map(row => {
      const family = taskFamily(row.taskKey);
      const rowStatus = allocationUnlockStatus(row, now);
      return [row.createdAt, row.taskKey ?? "", family.label, row.licenseId ?? "", row.amountMicros ?? "", upLabel(row.amountMicros), amountLabel(row.amountMicros), rowStatus, unlockLabel(row, now) ?? ""];
    }));
  };
  const selectFamily = (key: string) => setTaskKey(current => current === key ? "all" : key);
  return <div className="tasks-workspace">
    <MetricStrip className="stat-rail-dense" label="Task summary" items={[
      { label: "Total earned", value: amountLabel(recordedMicros), details: ["rewards_get_allocations_summary.totalAmountMicros"] },
      { label: "Pending unlock", value: accountPendingLoading && accountPendingMicros == null ? "…" : amountLabel(accountPendingMicros), details: [`rewards_get_allocations_summary.pendingAmountMicros${accountPendingFetchedAt ? ` · ${formatTimestampUtc(accountPendingFetchedAt)} UTC` : ""}${accountPendingPartial ? " · partial" : ""}${accountPendingError ? " · refresh failed" : ""}`] },
      { label: "Next unlock", value: nextUnlock ? (unlockDayLabel(nextUnlock) ?? "—") : "—", details: [walk?.nextUnlockAt ? "Earliest future availableAt in the full walk" : providerPaged ? "Not on this provider page" : "Earliest future availableAt in the loaded read"] },
      { label: "Allocations", value: walk ? walk.allocationCount.toLocaleString() : "—", details: [walk ? `Full walk through ${formatTimestampUtc(walk.fetchedAt)} UTC` : "Waiting for the full allocation walk"] },
    ]} />
    {partial && <p role="status" className="ops-status">Some allocation sources were unavailable. Showing the rows that loaded.</p>}

    <div className="tasks-by-task">
      <table className="tasks-family-table">
        <caption>By task</caption>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col" title="rewards_get_allocations rows in the full walk. Not this page.">Allocations</th>
            <th scope="col" title="totalMicros minus pendingMicros. pendingMicros sums amountMicros whose availableAt is after the walk instant.">Earned</th>
            <th scope="col" title="Sum of amountMicros with availableAt after the walk's fetchedAt.">Pending</th>
            <th scope="col" title="Distinct licenseId values with a positive amountMicros.">Licenses</th>
            <th scope="col" title="Family totalMicros divided by the walk's totalMicros.">Share</th>
          </tr>
        </thead>
        <tbody>
          {walkLoading && <tr><td colSpan={6}><span role="status" className="tasks-inline-wait"><RefreshCw size={12} className="animate-spin" aria-hidden="true" />Reading the full allocation history…</span></td></tr>}
          {!walkLoading && !walk && <tr><td colSpan={6}>Full allocation walk unavailable. Family totals are hidden so this page is not shown as the account.</td></tr>}
          {walk && families.length === 0 && <tr><td colSpan={6}>The walk read {walk.allocationCount.toLocaleString()} allocations and found no task families.</td></tr>}
          {families.map(family => <FamilyRow key={family.family.key} family={family} walkedTotal={walkedTotal} selected={taskKey === family.family.key} onSelect={() => selectFamily(family.family.key)} />)}
        </tbody>
      </table>
    </div>

    <div className="tasks-filters">
      <label>Task<select aria-label="Filter by task" className="ui-select" value={taskKey} onChange={event => setTaskKey(event.target.value)}><option value="all">All</option>{families.map(family => <option key={family.family.key} value={family.family.key}>{family.family.label}</option>)}{taskKey !== "all" && !families.some(family => family.family.key === taskKey) && <option value={taskKey}>{taskFamily(taskKey).label}</option>}</select></label>
      <label>Status<select aria-label="Filter by status" className="ui-select" value={status} onChange={event => setStatus(event.target.value as StatusFilter)}><option value="all">All</option><option value="completed">Completed</option><option value="pending">Pending</option></select></label>
      <label>Date<select aria-label="Filter by date range" className="ui-select" title="Uses createdAt on the loaded rows. The allocation walk's day is completedAt in UTC." value={range} onChange={event => setRange(event.target.value as RangeFilter)}><option value="7d">7D</option><option value="30d">30D</option><option value="all">All</option></select></label>
      <label className="tasks-search"><span className="sr-only">Search allocations</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task or license" value={query} onChange={event => onQueryChange(event.target.value)} /></label>
      <Button variant="outline" size="sm" disabled={!ordered.length} onClick={exportRows}><Download size={14} aria-hidden="true" />Export</Button>
    </div>
    {providerPaged && <p className="tasks-scope">Task, status, date, and search filter this provider page, not the full history.</p>}

    <div className="tasks-table-wrap">
      <table className="tasks-allocation-table" aria-label="Task allocation records">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Task</th>
            <th scope="col">License</th>
            <th scope="col" title="amountMicros. 1 UP = $1 USD.">Amount</th>
            <th scope="col" title="Pending unlock when availableAt is after now. Otherwise completed.">Status</th>
            <th scope="col">Unlocks</th>
          </tr>
        </thead>
        <tbody>
          {pageRows.length === 0 && <tr><td colSpan={6}>{rows.length ? "No allocations match these filters." : "No allocation records returned."}</td></tr>}
          {pageRows.map(row => {
            const family = taskFamily(row.taskKey);
            const rowStatus = allocationUnlockStatus(row, now);
            const unlock = unlockLabel(row, now);
            return <tr key={row.id}>
              <td>{formatDate(row.createdAt)}</td>
              <td>{family.label}</td>
              <td className="tasks-mono">{row.licenseId || "—"}</td>
              <td title={`${row.amountMicros ?? "unavailable"} micros`}><span className="tasks-amount">{amountLabel(row.amountMicros)}</span><span className="tasks-up">{upLabel(row.amountMicros)}</span></td>
              <td><Badge variant={rowStatus === "Pending unlock" ? "warning" : "success"}>{rowStatus}</Badge></td>
              <td>{unlock ? (unlockDayLabel(unlock) ?? "—") : "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <nav aria-label="Task allocations pagination" className="tasks-pager">
      <span aria-live="polite">{providerPaged ? `Provider page ${page}${data.pagination?.returnedCount != null ? ` · ${data.pagination.returnedCount.toLocaleString()} returned` : ""}` : `Page ${safeListPage} of ${pageCount} · ${ordered.length.toLocaleString()} filtered`}</span>
      <div className="flex gap-2">
        {providerPaged ? <>
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button>
          <Button variant="outline" size="sm" disabled={!data.pagination?.nextPage || data.pagination.unavailable} onClick={() => { if (data.pagination?.nextPage) onPageChange(data.pagination.nextPage); }}>Next</Button>
        </> : <>
          <Button variant="outline" size="sm" disabled={safeListPage <= 1} onClick={() => setListPage(value => Math.max(1, value - 1))}>Previous</Button>
          <Button variant="outline" size="sm" disabled={safeListPage >= pageCount} onClick={() => setListPage(value => value + 1)}>Next</Button>
        </>}
      </div>
    </nav>
  </div>;
}

function FamilyRow({ family, walkedTotal, selected, onSelect }: { family: TaskFamilyTotal; walkedTotal: bigint; selected: boolean; onSelect: () => void }) {
  const earned = family.pendingMicros === null ? null : family.totalMicros - family.pendingMicros;
  return <tr className={selected ? "is-selected" : ""}>
    <td><button type="button" aria-pressed={selected} onClick={onSelect}>{family.family.label}</button></td>
    <td>{family.allocationCount.toLocaleString()}</td>
    <td title={earned === null ? "Pending split was not reported" : `${earned.toString()} micros`}>{earned === null ? "—" : amountLabel(earned.toString())}</td>
    <td title={family.pendingMicros === null ? "Pending split was not reported" : `${family.pendingMicros.toString()} micros`}>{family.pendingMicros === null ? "—" : amountLabel(family.pendingMicros.toString())}</td>
    <td>{family.licenseCount.toLocaleString()}</td>
    <td>{shareLabel(family.totalMicros, walkedTotal)}</td>
  </tr>;
}

export function TasksWorkspace({ identity, scopeKey, revision, onUnauthorized, onLoadingChange, recordedMicros = null, accountPendingMicros, accountPendingFetchedAt, accountPendingLoading = false, accountPendingError = null, accountPendingPartial = false }: HistoryContext & AccountPendingProps & { scopeKey?: string; onLoadingChange?: (loading: boolean) => void }) {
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
  return <TaskResource identity={identity} scopeKey={scopeKey} revision={revision} onUnauthorized={onUnauthorized} page={viewState.page} onPageChange={page => updateViewState({ page })} query={viewState.query} onQueryChange={query => updateViewState({ query })} onLoadingChange={onLoadingChange} onRetry={() => setRetry(value => value + 1)} retry={retry} recordedMicros={recordedMicros} accountPendingMicros={accountPendingMicros} accountPendingFetchedAt={accountPendingFetchedAt} accountPendingLoading={accountPendingLoading} accountPendingError={accountPendingError} accountPendingPartial={accountPendingPartial} />;
}
