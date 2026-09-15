import { useEffect, useState } from "react";
import { getFleetPerformanceScan, type FleetPerformanceScan as FleetPerformanceScanData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { buildFleetAnalytics } from "../lib/fleet-analytics";
import { PerformanceHighlights } from "./performance-highlights";
import { DataTable } from "./data-table";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { operatorContextHref } from "../lib/operator-context";

const PAGE_SIZE = 25;
type ScanStatus = "all" | "bound" | "leased" | "flagged";
type ScanSort = "reward7d" | "uptime" | "reward24h" | "rewardAll";

function CompleteScanEarningsProfile({ rows }: { rows: FleetPerformanceScanData["rows"] }) {
  const analytics = buildFleetAnalytics(rows);
  return <Card className="analytics-panel mt-5">
    <CardHeader><CardTitle>Complete-scan earnings profile</CardTitle><p className="panel-note">Every value below is derived from the same ownership-checked scan. Counts use positive net reward values; totals preserve provider micro-units until USD display.</p></CardHeader>
    <CardContent><dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{analytics.map(window => <div key={window.key} className="metric-inset rounded-xl border border-[var(--border)] p-4"><dt className="metric-label">{window.label} earning licenses</dt><dd className="metric-value mt-2 text-xl">{window.earningLicenses === null ? "—" : window.earningLicenses.toLocaleString()}</dd><p className="panel-note mt-2">{window.totalRewardsMicros === null ? "Rewards unavailable" : `${formatRewards(window.totalRewardsMicros)} total rewards`}</p></div>)}</dl></CardContent>
  </Card>;
}

export function FleetPerformanceScan({ identity, revision, onUnauthorized, onData }: HistoryContext & { onData?: (data: FleetPerformanceScanData | null) => void }) {
  const [request, setRequest] = useState(0);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ScanStatus>("all");
  const [sort, setSort] = useState<ScanSort>("reward7d");
  const [selectedLicenseId, setSelectedLicenseId] = useState<string | null>(null);
  const [result, setResult] = useState<Resource<FleetPerformanceScanData> | null>(null);
  const key = [identity, revision, request].join(":");

  useEffect(() => {
    if (!request) return;
    setPage(1);
    return startResourceRead(key, signal => getFleetPerformanceScan(undefined, signal), setResult, onUnauthorized);
  }, [key, request, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  // Partial or failed scans must not render as complete whole-fleet analytics.
  const data = current && !current.loading && !current.error && !current.partial ? current.data : null;
  const rows = data?.rows ?? [];
  useEffect(() => { onData?.(data ?? null); }, [data, onData]);
  useEffect(() => { setPage(1); }, [query, status, sort]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = rows.filter(row => {
    const matchesQuery = !normalizedQuery || [row.alias, row.licenseId, row.nodeId].some(value => value?.toLocaleLowerCase().includes(normalizedQuery));
    const matchesStatus = status === "all" || status === "bound" && row.bound || status === "leased" && row.leased || status === "flagged" && row.flagged;
    return matchesQuery && matchesStatus;
  }).slice().sort((a, b) => {
    const aValue = sort === "uptime" ? a.uptime7d ?? -1 : sort === "reward24h" ? a.ups24hMicros : sort === "rewardAll" ? a.upsAllMicros : a.ups7dMicros;
    const bValue = sort === "uptime" ? b.uptime7d ?? -1 : sort === "reward24h" ? b.ups24hMicros : sort === "rewardAll" ? b.upsAllMicros : b.ups7dMicros;
    return bValue - aValue || (a.alias ?? "").localeCompare(b.alias ?? "") || (a.licenseId ?? "").localeCompare(b.licenseId ?? "");
  });
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const selectedRow = rows.find(row => row.licenseId === selectedLicenseId);
  const start = filtered.length ? (page - 1) * PAGE_SIZE + 1 : 0;
  const end = Math.min(page * PAGE_SIZE, filtered.length);

  return <Card className="table-panel">
    <CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Whole-fleet analytics</CardTitle><p className="panel-note mt-1">Optional read-only scan of every owned license for complete comparisons.</p></div><Button variant="outline" size="sm" disabled={current?.loading} onClick={() => setRequest(value => value + 1)}>{current?.loading ? "Scanning all licenses…" : data ? "Refresh full analysis" : "Analyze all licenses"}</Button></div></CardHeader>
    <CardContent>
      {!request && <p className="text-sm text-[var(--text-muted)]">Run this on-demand scan to rank the complete owned fleet. NodeHub will not extrapolate from the current page.</p>}
      {current?.loading && <p role="status" className="mt-3 text-sm text-[var(--text-muted)]">Checking every performance page. Large fleets can take up to two minutes.</p>}
      {current?.error && <p role="alert" className="state-callout mt-3 p-3 text-sm">{current.error} Incomplete results are never presented as whole-fleet analytics.</p>}
      {current?.partial && <p role="alert" className="state-callout mt-3 p-3 text-sm">The scan returned only partial coverage. Whole-fleet rankings stay hidden until every owned page is available.</p>}
      {data && <>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Scanned licenses</p><p className="metric-value mt-2">{data.totalLicenses.toLocaleString()}</p></div>
          <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Top 7D reward</p><p className="metric-value mt-2">{rows.length ? formatRewards(String(Math.max(...rows.map(row => row.ups7dMicros)))) : "—"}</p></div>
          <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">Lowest reported uptime</p><p className="metric-value mt-2">{rows.some(row => row.uptime7d !== null) ? formatUptime(Math.min(...rows.flatMap(row => row.uptime7d === null ? [] : [row.uptime7d]))) : "—"}</p></div>
        </div>
        <CompleteScanEarningsProfile rows={rows} />
        <div className="mt-5"><PerformanceHighlights performance={rows} complete totalLicenses={data.totalLicenses} /></div>
        <details className="mt-5">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-[var(--text-strong)]">View all scanned performance rows</summary>
          <div className="mt-4 flex flex-wrap items-end gap-3" role="search" aria-label="Complete fleet scan filters">
            <label className="chart-control-label min-w-60 flex-1"><span>Search scanned fleet</span><input aria-label="Search scanned fleet" className="ui-select mt-1 min-h-11 w-full px-3" type="search" placeholder="Alias, license ID, or node ID" value={query} onChange={event => setQuery(event.target.value)} /></label>
            <label className="chart-control-label"><span>Status</span><select aria-label="Filter scanned fleet by status" className="ui-select mt-1 min-h-11 px-3" value={status} onChange={event => setStatus(event.target.value as ScanStatus)}><option value="all">All statuses</option><option value="bound">Bound</option><option value="leased">Leased</option><option value="flagged">Flagged</option></select></label>
            <label className="chart-control-label"><span>Sort</span><select aria-label="Sort scanned fleet" className="ui-select mt-1 min-h-11 px-3" value={sort} onChange={event => setSort(event.target.value as ScanSort)}><option value="reward7d">Highest 7D rewards</option><option value="uptime">Highest uptime</option><option value="reward24h">Highest 24H rewards</option><option value="rewardAll">Highest lifetime rewards</option></select></label>
            <p className="panel-note pb-2">Showing {visible.length} of {filtered.length} filtered rows · {rows.length.toLocaleString()} scanned</p>
          </div>
          <DataTable label="All scanned license performance" headers={["License", "Node", "7D uptime", "24H rewards", "7D rewards", "Lifetime rewards"]} rows={visible.map(row => [
            <button type="button" className="min-h-11 max-w-52 text-left" aria-label={`Inspect reward and uptime history for ${row.alias || row.licenseId}`} aria-pressed={selectedLicenseId === row.licenseId} onClick={() => setSelectedLicenseId(row.licenseId!)}><span className="block truncate font-medium text-[var(--blue)] hover:underline" title={row.licenseId}>{row.alias || row.licenseId}</span><span className="mt-1 block text-xs text-[var(--text-subtle)]">Inspect reward &amp; uptime</span></button>,
            <span className="block max-w-44 truncate" title={row.nodeId}>{row.nodeId}</span>, formatUptime(row.uptime7d), formatRewards(String(row.ups24hMicros)), formatRewards(String(row.ups7dMicros)), formatRewards(String(row.upsAllMicros)),
          ])} empty="No scanned licenses match these filters." />
          {selectedRow && <section className="mt-5 border-t border-[var(--border-soft)] pt-5" aria-label="Selected scanned license analysis"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-base font-semibold text-[var(--text-strong)]">Selected license analysis</h3><p className="panel-note mt-1">{selectedRow.alias || selectedRow.licenseId} · History is loaded from the ownership-checked account endpoint.</p></div><Button variant="ghost" size="sm" onClick={() => setSelectedLicenseId(null)}>Close analysis</Button></div><div className="mt-4"><LicenseHistory key={selectedRow.licenseId} licenseId={selectedRow.licenseId!} initiallyOpened compact identity={identity} revision={revision} onUnauthorized={onUnauthorized} /></div></section>}
          <nav aria-label="Whole-fleet analytics pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span>{start}–{end} of {filtered.length.toLocaleString()} filtered rows</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={end >= filtered.length} onClick={() => setPage(value => value + 1)}>Next</Button></div></nav>
        </details>
        <p className="panel-note mt-4">Scan observed {formatTimestampUtc(data.fetchedAt)} UTC. Select a scanned license above to inspect its reward and uptime history, or open Licenses for the concise workspace.</p><a className="section-link mt-2" href={operatorContextHref("#/licenses")}>Open license inventory</a>
      </>}
    </CardContent>
  </Card>;
}
