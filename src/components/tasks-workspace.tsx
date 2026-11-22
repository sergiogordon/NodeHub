import { subscribeWorkspaceLocation } from "../lib/workspace-location";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, RefreshCw } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { TasksEarningsChart } from "./tasks-earnings-chart";
import { getTaskAllocations, type RewardAllocation, type TaskAllocationPage, type TaskReport, type TaskWindowId } from "../lib/bff-client";
import { formatDate, formatRewards, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { parseTasksViewState, replaceTasksViewState, type TaskRange } from "../lib/tasks-view-state";
import { taskFamily } from "../lib/task-families";
import { startTaskPage, startTaskReport, taskPageKey, taskReportKey } from "../lib/task-resources";
import { readResourceCache, type Resource } from "../lib/resource-state";
import { downloadCsv } from "../lib/csv";

type HistoryContext = { identity: string; revision: number; onUnauthorized: () => void };

const RANGES: Array<{ id: TaskRange; label: string; detail: string }> = [
  { id: "1d", label: "1D", detail: "Current Central Time day" },
  { id: "7d", label: "7D", detail: "Last 7 Central Time days" },
  { id: "30d", label: "30D", detail: "Last 30 Central Time days" },
  { id: "all", label: "All-Time", detail: "All allocations to date" },
];

function amountLabel(micros: string | null | undefined) {
  return formatRewardsUsd(micros);
}

function upLabel(micros: string | null | undefined) {
  return formatRewards(micros);
}

function compactCount(value: number) {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 10000) return value.toLocaleString();
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function shareWidth(part: string, total: string) {
  try {
    const whole = BigInt(total);
    if (whole === 0n) return 0;
    const hundredths = BigInt(part) * 10000n / (whole < 0n ? -whole : whole);
    return Math.max(0, Math.min(100, Number(hundredths) / 100));
  } catch {
    return 0;
  }
}

function shareLabel(part: string, total: string) {
  const width = shareWidth(part, total);
  return `${width.toFixed(width >= 10 ? 1 : 2)}%`;
}

function unlockDayLabel(iso: string | null | undefined) {
  if (!iso) return null;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);
}

/** Long IDs keep their start and end visible; short ones render as one plain string. */
function MiddleTruncated({ text }: { text: string }) {
  if (text.length <= 14) return <span className="tasks-id">{text}</span>;
  return <span className="tasks-id" title={text}><span className="tasks-id-head">{text.slice(0, -6)}</span><span className="tasks-id-tail">{text.slice(-6)}</span></span>;
}

function failureMessage(totals: boolean, list: boolean) {
  if (totals && list) return "Task totals and the allocations list could not be loaded.";
  return totals ? "Task totals could not be loaded." : "The allocations list could not be loaded.";
}

function rowPending(row: RewardAllocation, now: number) {
  if (!row.availableAt) return false;
  const unlock = Date.parse(row.availableAt);
  return Number.isFinite(unlock) && unlock > now;
}

export function TaskAllocationView({
  range,
  report,
  reportLoading,
  rows,
  page,
  pageCount,
  total,
  listLoading,
  building = false,
  reportFailed = false,
  listFailed = false,
  exporting = false,
  exportError = null,
  taskKey,
  status,
  query,
  masked,
  onRange,
  onPage,
  onTask,
  onStatus,
  onQuery,
  onExport,
}: {
  range: TaskRange;
  report: TaskReport | null;
  reportLoading: boolean;
  rows: RewardAllocation[];
  page: number;
  pageCount: number;
  total: number;
  listLoading: boolean;
  building?: boolean;
  reportFailed?: boolean;
  listFailed?: boolean;
  exporting?: boolean;
  exportError?: string | null;
  taskKey: string;
  status: string;
  query: string;
  masked: boolean;
  onRange: (range: TaskRange) => void;
  onPage: (page: number) => void;
  onTask: (task: string) => void;
  onStatus: (status: string) => void;
  onQuery: (query: string) => void;
  onExport: () => void;
}) {
  const now = Date.now();
  const summary = report?.summary;
  const families = report?.families ?? [];
  const ready = report?.state === "ready" && summary;
  const totalsFailed = reportFailed && !report;
  const rangeDetail = RANGES.find(item => item.id === range)?.detail ?? "";
  return <div className="tasks-workspace">
    <div className="tasks-range-bar">
      <div className="license-window-tabs tasks-range" role="group" aria-label="Task timeframe">
        {RANGES.map(item => <button key={item.id} type="button" aria-pressed={range === item.id} title={item.detail} onClick={() => onRange(item.id)}>{item.label}</button>)}
      </div>
      <p className="tasks-range-note">{rangeDetail}{rangeDetail.includes("Central Time") ? "" : " · Central Time"}</p>
    </div>

    <h2 className="sr-only">Task totals</h2>
    {totalsFailed ? null : !ready ? <div className="tasks-skeleton" role="status" aria-label="Loading task totals"><span /><span /><span /><span /></div> : <MetricStrip className="stat-rail-dense" label="Task summary" items={[
      { label: "Total earned", value: amountLabel(summary.earnedMicros), details: [`Central Time ${range === "1d" ? "day" : range === "all" ? "all-time" : range} · updated ${formatTimestampUtc(report.fetchedAt)} UTC`] },
      { label: "Pending unlock", value: amountLabel(summary.pendingMicros), details: ["Not yet available to claim"] },
      { label: "Next unlock", value: summary.nextUnlockAt ? (unlockDayLabel(summary.nextUnlockAt) ?? "—") : "—", details: [summary.nextUnlockAt ? "Earliest unlock in this range" : "Nothing unlocking in this range"] },
      { label: "Allocations", value: compactCount(summary.allocationCount), details: [`${summary.allocationCount.toLocaleString()} in this range`] },
    ]} />}

    {!totalsFailed && <TasksEarningsChart series={ready ? report.series ?? [] : null} note={ready ? report.chartNote : undefined} loading={!ready} />}

    {reportLoading && ready && <p role="status" className="panel-note">Refreshing task totals…</p>}
    <div className="tasks-by-task">
      <table className="tasks-family-table">
        <caption>By task</caption>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col" className="tasks-col-extra" title="Allocations in this Central Time window.">Allocations</th>
            <th scope="col" title="Total minus amounts still locked.">Earned</th>
            <th scope="col" className="tasks-col-extra" title="Amounts that unlock later.">Pending</th>
            <th scope="col" className="tasks-col-extra" title="Licenses with earnings in this range.">Licenses</th>
            <th scope="col" title="Share of the range total.">Share</th>
          </tr>
        </thead>
        <tbody>
          {totalsFailed && <tr><td colSpan={6}>Task totals are unavailable.</td></tr>}
          {!ready && !totalsFailed && <tr><td colSpan={6}><span role="status" className="tasks-inline-wait"><RefreshCw size={12} className="animate-spin" aria-hidden="true" />Loading task totals…</span></td></tr>}
          {ready && families.length === 0 && <tr><td colSpan={6}>No task allocations in this range.</td></tr>}
          {ready && families.map(family => {
            const width = shareWidth(family.totalMicros, summary.totalMicros);
            return <tr key={family.key} className={taskKey === family.key ? "is-selected" : ""}>
              <td><button type="button" aria-pressed={taskKey === family.key} onClick={() => onTask(taskKey === family.key ? "all" : family.key)}>{family.label}</button></td>
              <td className="tasks-col-extra">{family.allocationCount.toLocaleString()}</td>
              <td title={`${family.earnedMicros} micros`}>{amountLabel(family.earnedMicros)}</td>
              <td className="tasks-col-extra" title={`${family.pendingMicros} micros`}>{amountLabel(family.pendingMicros)}</td>
              <td className="tasks-col-extra">{family.licenseCount.toLocaleString()}</td>
              <td>
                <span className="tasks-share-cell">
                  <span>{shareLabel(family.totalMicros, summary.totalMicros)}</span>
                  <span className="tasks-share-track" aria-hidden="true"><i style={{ width: `${width}%` }} /></span>
                </span>
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>

    <h2 className="sr-only">Allocation records</h2>
    <div className="tasks-filters">
      <label>Task<select aria-label="Filter by task" className="ui-select" value={taskKey} onChange={event => onTask(event.target.value)}><option value="all">All</option>{families.map(family => <option key={family.key} value={family.key}>{family.label}</option>)}</select></label>
      <label>Status<select aria-label="Filter by status" className="ui-select" value={status} onChange={event => onStatus(event.target.value)}><option value="all">All</option><option value="completed">Completed</option><option value="pending">Pending</option></select></label>
      <label className="tasks-search"><span className="sr-only">Search allocations</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task or license" value={query} onChange={event => onQuery(event.target.value)} /></label>
      <Button variant="outline" size="sm" disabled={!total || building || listLoading || exporting} onClick={onExport}>{exporting ? <RefreshCw size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}{exporting ? "Exporting…" : "Export"}</Button>
      {exportError && <p role="alert" className="tasks-export-error">{exportError}</p>}
    </div>

    <div className="tasks-table-wrap">
      <table className="tasks-allocation-table" aria-label="Task allocation records">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Task</th>
            <th scope="col">License</th>
            <th scope="col" title="1 UP = $1 USD.">Amount</th>
            <th scope="col" title="Pending until the unlock date, then completed.">Status</th>
            <th scope="col">Unlocks</th>
          </tr>
        </thead>
        <tbody>
          {listLoading && !listFailed && rows.length === 0 && Array.from({ length: 6 }, (_, index) => <tr key={index} className="tasks-row-skeleton" aria-hidden="true"><td colSpan={6} /></tr>)}
          {listFailed && rows.length === 0 && <tr><td colSpan={6}>Allocations are unavailable.</td></tr>}
          {!listLoading && !listFailed && rows.length === 0 && <tr><td colSpan={6}>{ready ? "No allocations match." : totalsFailed ? "No allocations to show." : "Loading allocations…"}</td></tr>}
          {rows.map(row => {
            const family = taskFamily(row.taskKey);
            const pending = rowPending(row, now);
            const unlock = unlockDayLabel(row.availableAt);
            return <tr key={row.id}>
              <td className="tasks-c-date">{formatDate(row.createdAt)}</td>
              <td className="tasks-c-task">{family.label}</td>
              <td className="tasks-mono tasks-c-license"><MiddleTruncated text={maskIdentifier(row.licenseId, masked) || "—"} /></td>
              <td className="tasks-c-amount" title={`${row.amountMicros ?? "unavailable"} micros`}><span className="tasks-amount">{amountLabel(row.amountMicros)}</span><span className="tasks-up">{upLabel(row.amountMicros)}</span></td>
              <td className="tasks-c-status"><span className={`tasks-status${pending ? " is-pending" : ""}`}>{pending ? "Pending unlock" : "Completed"}</span></td>
              <td className="tasks-c-unlocks" data-label={unlock ? "Unlocks " : undefined}>{unlock ?? "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <nav aria-label="Task allocations pagination" className="tasks-pager">
      <span aria-live="polite">{building ? `${total.toLocaleString()} matching records loaded so far · full history loading…` : listLoading ? "Refreshing this page…" : `Page ${page} of ${pageCount} · ${total.toLocaleString()} in this range`}</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1 || listLoading} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={page >= pageCount || listLoading} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </nav>
  </div>;
}

export function TasksWorkspace({ identity, scopeKey = identity, revision, onUnauthorized, onLoadingChange }: HistoryContext & { scopeKey?: string; onLoadingChange?: (loading: boolean) => void }) {
  const [viewState, setViewState] = useState(() => parseTasksViewState());
  const [retry, setRetry] = useState(0);
  const [taskKey, setTaskKey] = useState("all");
  const [status, setStatus] = useState("all");
  const [reportResult, setReportResult] = useState<Resource<TaskReport> | null>(null);
  const [queryInput, setQueryInput] = useState(viewState.query);
  const sentQuery = useRef(viewState.query);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [pageResult, setPageResult] = useState<Resource<TaskAllocationPage> | null>(null);
  const reportKey = taskReportKey(scopeKey, viewState.range);
  const selection = { window: viewState.range, page: viewState.page, task: taskKey, status, query: viewState.query };
  const pageKey = taskPageKey(scopeKey, selection);
  const currentReport = reportResult?.identity === reportKey ? reportResult : readResourceCache<TaskReport>(reportKey, scopeKey, reportKey);
  const currentPage = pageResult?.identity === pageKey ? pageResult : readResourceCache<TaskAllocationPage>(pageKey, scopeKey, pageKey);
  const report = currentReport?.data ?? null;
  const pageData = currentPage?.data ?? null;
  const reportLoading = currentReport?.loading ?? true;
  const listLoading = currentPage?.loading ?? true;
  const reportError = currentReport?.error ?? currentReport?.refreshError;
  const listError = currentPage?.error ?? currentPage?.refreshError;
  const { masked } = useLicenseIdsMasked(identity);
  useEffect(() => { setViewState(parseTasksViewState()); setRetry(0); setTaskKey("all"); setStatus("all"); }, [identity, revision]);
  useEffect(() => {
    const sync = () => setViewState(parseTasksViewState());
    return subscribeWorkspaceLocation(sync);
  }, []);
  const updateViewState = (patch: Partial<typeof viewState>) => {
    const next = { ...viewState, ...patch };
    setViewState(next);
    replaceTasksViewState(next);
  };
  useEffect(() => startTaskReport(identity, scopeKey, viewState.range, setReportResult, onUnauthorized, retry > 0), [identity, scopeKey, onUnauthorized, retry, revision, viewState.range]);
  useEffect(() => startTaskPage(identity, scopeKey, { window: viewState.range, page: viewState.page, task: taskKey, status, query: viewState.query }, setPageResult, onUnauthorized, retry > 0), [identity, scopeKey, onUnauthorized, retry, revision, status, taskKey, viewState.page, viewState.query, viewState.range]);
  useEffect(() => { onLoadingChange?.(reportLoading || listLoading); }, [listLoading, onLoadingChange, reportLoading]);
  const updateRef = useRef(updateViewState);
  updateRef.current = updateViewState;
  useEffect(() => {
    if (viewState.query !== sentQuery.current) { sentQuery.current = viewState.query; setQueryInput(viewState.query); }
  }, [viewState.query]);
  useEffect(() => {
    if (queryInput.trim() === sentQuery.current) return;
    const timer = window.setTimeout(() => {
      sentQuery.current = queryInput.trim();
      updateRef.current({ query: queryInput, page: 1 });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [queryInput]);
  const exportRows = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await runExport();
    } catch {
      setExportError("Export failed. Try again.");
    } finally {
      setExporting(false);
    }
  };
  const runExport = async () => {
    const envelope = await getTaskAllocations({ window: viewState.range as TaskWindowId, task: taskKey, status, query: viewState.query, exportAll: true });
    if (envelope.state === "unavailable" || envelope.state === "error" || !envelope.data) throw new Error("export failed");
    const rows = envelope.data?.allocations ?? [];
    downloadCsv("nodehub-task-allocations.csv", ["created_at", "task_key", "task", "license_id", "amount_micros", "amount_up", "amount_usd", "status", "unlocks"], rows.map(row => {
      const family = taskFamily(row.taskKey);
      return [row.createdAt, row.taskKey ?? "", family.label, row.licenseId ?? "", row.amountMicros ?? "", upLabel(row.amountMicros), amountLabel(row.amountMicros), rowPending(row, Date.now()) ? "Pending unlock" : "Completed", unlockDayLabel(row.availableAt) ?? ""];
    }));
  };
  return <div className="flex flex-col gap-3">
    {(reportError || listError) && <div role="alert" className="ops-status"><AlertTriangle size={16} aria-hidden="true" />{failureMessage(Boolean(reportError), Boolean(listError))} <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>Retry allocation records</Button></div>}
    <TaskAllocationView
      range={viewState.range}
      report={report}
      reportLoading={reportLoading}
      rows={pageData?.allocations ?? []}
      page={pageData?.page ?? viewState.page}
      pageCount={pageData?.pageCount ?? 1}
      total={pageData?.totalCount ?? 0}
      listLoading={listLoading}
      building={pageData?.state === "building"}
      reportFailed={Boolean(reportError)}
      listFailed={Boolean(listError)}
      exporting={exporting}
      exportError={exportError}
      taskKey={taskKey}
      status={status}
      query={queryInput}
      masked={masked}
      onRange={range => updateViewState({ range, page: 1 })}
      onPage={page => updateViewState({ page })}
      onTask={task => { setTaskKey(task); updateViewState({ page: 1 }); }}
      onStatus={next => { setStatus(next); updateViewState({ page: 1 }); }}
      onQuery={setQueryInput}
      onExport={() => { void exportRows(); }}
    />
  </div>;
}
