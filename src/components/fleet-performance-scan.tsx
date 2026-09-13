import { useEffect, useState } from "react";
import { getFleetPerformanceScan, type FleetPerformanceScan as FleetPerformanceScanData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { PerformanceHighlights } from "./performance-highlights";
import { DataTable } from "./data-table";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";

const PAGE_SIZE = 25;

export function FleetPerformanceScan({ identity, revision, onUnauthorized, onData }: HistoryContext & { onData?: (data: FleetPerformanceScanData | null) => void }) {
  const [request, setRequest] = useState(0);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Resource<FleetPerformanceScanData> | null>(null);
  const key = [identity, revision, request].join(":");
  useEffect(() => {
    if (!request) return;
    setPage(1);
    return startResourceRead(key, signal => getFleetPerformanceScan(undefined, signal), setResult, onUnauthorized);
  }, [key, request, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  const data = current?.data;
  const rows = data?.rows ?? [];
  useEffect(() => { onData?.(data ?? null); }, [data, onData]);
  const visible = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const start = rows.length ? (page - 1) * PAGE_SIZE + 1 : 0;
  const end = Math.min(page * PAGE_SIZE, rows.length);
  return <Card className="table-panel">
    <CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Whole-fleet analytics</CardTitle><p className="panel-note mt-1">Optional read-only scan of every owned license for complete comparisons.</p></div><Button variant="outline" size="sm" disabled={current?.loading} onClick={() => setRequest(value => value + 1)}>{current?.loading ? "Scanning all licenses…" : data ? "Refresh full analysis" : "Analyze all licenses"}</Button></div></CardHeader>
    <CardContent>
      {!request && <p className="text-sm text-[var(--text-muted)]">Run this on-demand scan to rank the complete owned fleet. NodeHub will not extrapolate from the current page.</p>}
      {current?.loading && <p role="status" className="mt-3 text-sm text-[var(--text-muted)]">Checking every performance page. Large fleets can take up to two minutes.</p>}
      {current?.error && <p role="alert" className="state-callout mt-3 p-3 text-sm">{current.error} Incomplete results are never presented as whole-fleet analytics.</p>}
      {data && <><div className="mt-4 grid gap-3 sm:grid-cols-3"><div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Scanned licenses</p><p className="metric-value mt-2">{data.totalLicenses.toLocaleString()}</p></div><div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Top 7D reward</p><p className="metric-value mt-2">{rows.length ? formatRewards(String(Math.max(...rows.map(row => row.ups7dMicros)))) : "—"}</p></div><div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Lowest reported uptime</p><p className="metric-value mt-2">{rows.some(row => row.uptime7d !== null) ? formatUptime(Math.min(...rows.flatMap(row => row.uptime7d === null ? [] : [row.uptime7d]))) : "—"}</p></div></div><div className="mt-5"><PerformanceHighlights performance={rows} complete totalLicenses={data.totalLicenses} /></div><details className="mt-5"><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-[var(--text-strong)]">View all scanned performance rows</summary><DataTable label="All scanned license performance" headers={["License", "Node", "7D uptime", "24H rewards", "7D rewards", "Lifetime rewards"]} rows={visible.map(row => [<span className="block max-w-44 truncate" title={row.licenseId}>{row.alias || row.licenseId}</span>, <span className="block max-w-44 truncate" title={row.nodeId}>{row.nodeId}</span>, formatUptime(row.uptime7d), formatRewards(String(row.ups24hMicros)), formatRewards(String(row.ups7dMicros)), formatRewards(String(row.upsAllMicros))])} empty="No complete performance rows returned." /><nav aria-label="Whole-fleet analytics pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span>{start}–{end} of {rows.length.toLocaleString()} scanned rows</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={end >= rows.length} onClick={() => setPage(value => value + 1)}>Next</Button></div></nav></details><p className="panel-note mt-4">Scan observed {new Date(data.fetchedAt).toLocaleString()}. Open Licenses to inspect an individual license’s reward and uptime history.</p><a className="section-link mt-2" href="#/licenses">Open license inventory</a></>}
    </CardContent>
  </Card>;
}
