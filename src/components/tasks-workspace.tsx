import { useEffect, useState } from "react";
import { AlertTriangle, Download, RefreshCw } from "lucide-react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { TasksEarningsChart } from "./tasks-earnings-chart";
import { getTaskAllocations, getTaskReport, type ReadEnvelope, type RewardAllocation, type TaskAllocationPage, type TaskReport, type TaskWindowId } from "../lib/bff-client";
import { formatDate, formatRewards, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { parseTasksViewState, replaceTasksViewState, type TaskRange } from "../lib/tasks-view-state";
import { taskFamily } from "../lib/task-families";
import { downloadCsv } from "../lib/csv";

type HistoryContext = { identity: string; revision: number; onUnauthorized: () => void };

const RANGES: Array<{ id: TaskRange; label: string; detail: string }> = [
  { id: "1d", label: "1D", detail: "Current Central Time day" },
  { id: "7d", label: "7D", detail: "Last 7 Central Time days" },
  { id: "30d", label: "30D", detail: "Last 30 Central Time days" },
  { id: "all", label: "All-Time", detail: "Every allocation in the cached walk" },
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

function rowPending(row: RewardAllocation, now: number) {
  if (!row.availableAt) return false;
  const unlock = Date.parse(row.availableAt);
  return Number.isFinite(unlock) && unlock > now;
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
  });
}

async function pollReady<T extends { state: string }>(read: (signal: AbortSignal) => Promise<ReadEnvelope<T>>, signal: AbortSignal) {
  for (let attempt = 0; attempt < 48; attempt += 1) {
    const envelope = await read(signal);
    if (envelope.state === "error" || envelope.state === "unavailable") throw new Error(envelope.reason ?? "task_report_unavailable");
    if (envelope.data?.state === "ready") return envelope.data;
    await delay(280, signal);
  }
  throw new Error("task_report_timeout");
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
  return <div className="tasks-workspace">
    <div className="tasks-range-bar">
      <div className="license-window-tabs tasks-range" role="group" aria-label="Task timeframe">
        {RANGES.map(item => <button key={item.id} type="button" aria-pressed={range === item.id} title={item.detail} onClick={() => onRange(item.id)}>{item.label}</button>)}
      </div>
      <p className="tasks-range-note">{RANGES.find(item => item.id === range)?.detail}. Totals, the chart, and the list use this window.</p>
    </div>

    {reportLoading || !ready ? <div className="tasks-skeleton" role="status" aria-label="Loading task totals"><span /><span /><span /><span /></div> : <MetricStrip className="stat-rail-dense" label="Task summary" items={[
      { label: "Total earned", value: amountLabel(summary.earnedMicros), details: [`Central Time ${range === "1d" ? "day" : range === "all" ? "all-time" : range} · fetched ${formatTimestampUtc(report.fetchedAt)} UTC`] },
      { label: "Pending unlock", value: amountLabel(summary.pendingMicros), details: ["amountMicros with availableAt after the report instant"] },
      { label: "Next unlock", value: summary.nextUnlockAt ? (unlockDayLabel(summary.nextUnlockAt) ?? "—") : "—", details: [summary.nextUnlockAt ? "Earliest future availableAt in this window" : "No future availableAt in this window"] },
      { label: "Allocations", value: compactCount(summary.allocationCount), details: [`${summary.allocationCount.toLocaleString()} allocations in this window`] },
    ]} />}

    <TasksEarningsChart series={ready ? report.series ?? [] : null} note={ready ? report.chartNote : undefined} loading={reportLoading || !ready} />

    <div className="tasks-by-task">
      <table className="tasks-family-table">
        <caption>By task</caption>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col" title="Allocations in this Central Time window.">Allocations</th>
            <th scope="col" title="Window total minus amountMicros still awaiting availableAt.">Earned</th>
            <th scope="col" title="Sum of amountMicros with availableAt after the report instant.">Pending</th>
            <th scope="col" title="Distinct license ids with a positive amount in this window.">Licenses</th>
            <th scope="col" title="Family total divided by the window total.">Share</th>
          </tr>
        </thead>
        <tbody>
          {(reportLoading || !ready) && <tr><td colSpan={6}><span role="status" className="tasks-inline-wait"><RefreshCw size={12} className="animate-spin" aria-hidden="true" />Loading task totals…</span></td></tr>}
          {ready && families.length === 0 && <tr><td colSpan={6}>This window has no task allocations.</td></tr>}
          {ready && families.map(family => {
            const width = shareWidth(family.totalMicros, summary.totalMicros);
            return <tr key={family.key} className={taskKey === family.key ? "is-selected" : ""}>
              <td><button type="button" aria-pressed={taskKey === family.key} onClick={() => onTask(taskKey === family.key ? "all" : family.key)}>{family.label}</button></td>
              <td>{family.allocationCount.toLocaleString()}</td>
              <td title={`${family.earnedMicros} micros`}>{amountLabel(family.earnedMicros)}</td>
              <td title={`${family.pendingMicros} micros`}>{amountLabel(family.pendingMicros)}</td>
              <td>{family.licenseCount.toLocaleString()}</td>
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

    <div className="tasks-filters">
      <label>Task<select aria-label="Filter by task" className="ui-select" value={taskKey} onChange={event => onTask(event.target.value)}><option value="all">All</option>{families.map(family => <option key={family.key} value={family.key}>{family.label}</option>)}</select></label>
      <label>Status<select aria-label="Filter by status" className="ui-select" value={status} onChange={event => onStatus(event.target.value)}><option value="all">All</option><option value="completed">Completed</option><option value="pending">Pending</option></select></label>
      <label className="tasks-search"><span className="sr-only">Search allocations</span><Input aria-label="Filter task allocation records" name="allocation-search" autoComplete="off" type="search" placeholder="Search task or license" value={query} onChange={event => onQuery(event.target.value)} /></label>
      <Button variant="outline" size="sm" disabled={!total} onClick={onExport}><Download size={14} aria-hidden="true" />Export</Button>
    </div>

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
          {listLoading && Array.from({ length: 6 }, (_, index) => <tr key={index} className="tasks-row-skeleton" aria-hidden="true"><td colSpan={6} /></tr>)}
          {!listLoading && rows.length === 0 && <tr><td colSpan={6}>{ready ? "No allocations match this window." : "Loading allocations…"}</td></tr>}
          {!listLoading && rows.map(row => {
            const family = taskFamily(row.taskKey);
            const pending = rowPending(row, now);
            const unlock = unlockDayLabel(row.availableAt);
            return <tr key={row.id}>
              <td>{formatDate(row.createdAt)}</td>
              <td>{family.label}</td>
              <td className="tasks-mono">{maskIdentifier(row.licenseId, masked) || "—"}</td>
              <td title={`${row.amountMicros ?? "unavailable"} micros`}><span className="tasks-amount">{amountLabel(row.amountMicros)}</span><span className="tasks-up">{upLabel(row.amountMicros)}</span></td>
              <td><Badge variant={pending ? "warning" : "success"}>{pending ? "Pending unlock" : "Completed"}</Badge></td>
              <td>{unlock ?? "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <nav aria-label="Task allocations pagination" className="tasks-pager">
      <span aria-live="polite">{listLoading ? "Loading this page…" : `Page ${page} of ${pageCount} · ${total.toLocaleString()} in this window`}</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1 || listLoading} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={page >= pageCount || listLoading} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </nav>
  </div>;
}

export function TasksWorkspace({ identity, revision, onUnauthorized, onLoadingChange }: HistoryContext & { scopeKey?: string; onLoadingChange?: (loading: boolean) => void }) {
  const [viewState, setViewState] = useState(() => parseTasksViewState());
  const [retry, setRetry] = useState(0);
  const [taskKey, setTaskKey] = useState("all");
  const [status, setStatus] = useState("all");
  const [report, setReport] = useState<TaskReport | null>(null);
  const [reportLoading, setReportLoading] = useState(true);
  const [reportError, setReportError] = useState<string | null>(null);
  const [pageData, setPageData] = useState<TaskAllocationPage | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const { masked } = useLicenseIdsMasked(identity);
  useEffect(() => { setViewState(parseTasksViewState()); setRetry(0); setTaskKey("all"); setStatus("all"); }, [identity, revision]);
  useEffect(() => {
    const sync = () => setViewState(parseTasksViewState());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const updateViewState = (patch: Partial<typeof viewState>) => {
    const next = { ...viewState, ...patch };
    setViewState(next);
    replaceTasksViewState(next);
  };
  useEffect(() => {
    const controller = new AbortController();
    setReportLoading(true);
    setReportError(null);
    pollReady(signal => getTaskReport(viewState.range as TaskWindowId, fetch, signal), controller.signal)
      .then(data => { if (!controller.signal.aborted) setReport(data); })
      .catch(error => { if (!controller.signal.aborted && error?.name !== "AbortError") { setReport(null); setReportError(error instanceof Error ? error.message : "task_report_unavailable"); if (String(error).includes("401")) onUnauthorized(); } })
      .finally(() => { if (!controller.signal.aborted) setReportLoading(false); });
    return () => controller.abort();
  }, [identity, onUnauthorized, retry, revision, viewState.range]);
  useEffect(() => {
    const controller = new AbortController();
    setListLoading(true);
    setListError(null);
    pollReady(signal => getTaskAllocations({ window: viewState.range as TaskWindowId, page: viewState.page, task: taskKey, status, query: viewState.query }, fetch, signal), controller.signal)
      .then(data => { if (!controller.signal.aborted) setPageData(data); })
      .catch(error => { if (!controller.signal.aborted && error?.name !== "AbortError") { setPageData(null); setListError(error instanceof Error ? error.message : "task_allocations_unavailable"); } })
      .finally(() => { if (!controller.signal.aborted) setListLoading(false); });
    return () => controller.abort();
  }, [identity, retry, revision, status, taskKey, viewState.page, viewState.query, viewState.range]);
  useEffect(() => { onLoadingChange?.(reportLoading || listLoading); }, [listLoading, onLoadingChange, reportLoading]);
  const exportRows = async () => {
    const envelope = await getTaskAllocations({ window: viewState.range as TaskWindowId, task: taskKey, status, query: viewState.query, exportAll: true });
    const rows = envelope.data?.allocations ?? [];
    downloadCsv("nodehub-task-allocations.csv", ["created_at", "task_key", "task", "license_id", "amount_micros", "amount_up", "amount_usd", "status", "unlocks"], rows.map(row => {
      const family = taskFamily(row.taskKey);
      return [row.createdAt, row.taskKey ?? "", family.label, row.licenseId ?? "", row.amountMicros ?? "", upLabel(row.amountMicros), amountLabel(row.amountMicros), rowPending(row, Date.now()) ? "Pending unlock" : "Completed", unlockDayLabel(row.availableAt) ?? ""];
    }));
  };
  return <div className="flex flex-col gap-3">
    <div>
      <h1 className="text-2xl font-semibold tracking-normal">Tasks</h1>
      <p className="mt-1 text-sm text-muted-foreground">Reward allocations by task, on one Central Time window.</p>
    </div>
    {(reportError || listError) && <div role="alert" className="ops-status"><AlertTriangle size={16} aria-hidden="true" />Task totals could not be loaded. <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>Retry allocation records</Button></div>}
    <TaskAllocationView
      range={viewState.range}
      report={report}
      reportLoading={reportLoading}
      rows={pageData?.allocations ?? []}
      page={pageData?.page ?? viewState.page}
      pageCount={pageData?.pageCount ?? 1}
      total={pageData?.totalCount ?? 0}
      listLoading={listLoading}
      taskKey={taskKey}
      status={status}
      query={viewState.query}
      masked={masked}
      onRange={range => updateViewState({ range, page: 1 })}
      onPage={page => updateViewState({ page })}
      onTask={task => { setTaskKey(task); updateViewState({ page: 1 }); }}
      onStatus={next => { setStatus(next); updateViewState({ page: 1 }); }}
      onQuery={query => updateViewState({ query, page: 1 })}
      onExport={() => { void exportRows(); }}
    />
  </div>;
}
