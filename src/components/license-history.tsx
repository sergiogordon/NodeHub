import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { getLicenseHistory, type LicenseHistoryData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate, formatRewardsUsd as formatRewards, parseMicros } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { uptimeGeometry } from "../lib/uptime-series";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { LicensePerformanceChart } from "./license-performance-chart";

export type HistoryContext = { identity: string; revision: number; onUnauthorized: () => void };

export function UptimeTrend({ data }: { data: LicenseHistoryData }) {
  const geometry = uptimeGeometry(data.daily, data.startDate, data.endDate);
  return <Card className="chart-panel"><CardHeader><CardTitle>Uptime trend</CardTitle></CardHeader><CardContent>
    <p className="panel-note mb-3">Daily uptime · UTC dates · {formatDate(data.startDate)} – {formatDate(data.endDate)}</p>
    {geometry.points.length ? <svg viewBox="0 0 770 215" className="chart-svg h-auto min-h-40 w-full" role="img" aria-label="Daily license uptime">
      {[0, 50, 100].map(percent => <g key={percent}><line x1="85" x2="735" y1={180 - percent * 1.5} y2={180 - percent * 1.5} stroke="var(--chart-grid)" strokeDasharray="4 4" /><text x="75" y={184 - percent * 1.5} textAnchor="end" fontSize="11" fill="var(--chart-label)">{percent}%</text></g>)}
      <path d={geometry.line} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" />
      {geometry.points.map(point => <circle key={point.date} cx={point.x} cy={point.y} r="3" fill="var(--chart-line)"><title>{point.date + ": " + formatUptime(point.uptime)}</title></circle>)}
      <text x="85" y="207" fontSize="11" fill="var(--chart-label)">{data.startDate}</text><text x="735" y="207" textAnchor="end" fontSize="11" fill="var(--chart-label)">{data.endDate}</text>
    </svg> : <p className="py-8 text-sm text-slate-600">No uptime records returned in this period.</p>}
    <p className="panel-note mt-3">Gaps mean no record was returned—not zero uptime.</p>
  </CardContent></Card>;
}

export function LicenseHistoryContent({ data }: { data: LicenseHistoryData }) {
  const [page, setPage] = useState(1);
  const maxPage = Math.max(1, Math.ceil(data.daily.length / 25));
  const selectedPage = Math.min(page, maxPage);
  const total = data.daily.reduce((sum, row) => sum + (parseMicros(row.amountMicros) ?? 0n), 0n);
  const earningDays = data.daily.filter(row => (parseMicros(row.amountMicros) ?? 0n) > 0n).length;
  const avgUptime = data.daily.length ? data.daily.reduce((sum, row) => sum + row.uptime, 0) / data.daily.length : null;
  const taskDays = new Map<string, number>();
  for (const row of data.daily) for (const bucket of new Set(row.buckets ?? [])) taskDays.set(bucket, (taskDays.get(bucket) ?? 0) + 1);
  const taskMix = [...taskDays.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">{[["Recorded rewards", data.daily.length ? formatRewards(total) : "—"], ["Days with earnings", data.daily.length ? earningDays.toLocaleString() : "—"], ["Average reported uptime", formatUptime(avgUptime)]].map(([label, value]) => <Card className="metric-panel" key={label}><CardContent className="p-4"><p className="metric-label">{label}</p><p className="metric-value mt-2">{value}</p></CardContent></Card>)}</div>
    <p className="panel-note">Based on {data.daily.length} returned daily records in the selected {data.days}-day window. Missing days are excluded, not assumed to be zero.</p>
    <LicensePerformanceChart data={data} />
    <Card className="table-panel"><CardHeader><CardTitle>Task mix</CardTitle><p className="panel-note">Provider activity categories observed on returned days. A category is counted once per day; this is not a task-volume estimate.</p></CardHeader><CardContent>{taskMix.length ? <div className="flex flex-wrap gap-2">{taskMix.map(([bucket, days]) => <Badge key={bucket} variant="muted">{bucket} · {days.toLocaleString()} {days === 1 ? "day" : "days"}</Badge>)}</div> : <p className="text-sm text-[var(--text-muted)]">No task categories were returned for this period.</p>}</CardContent></Card>
    <DataTable label="License daily history" headers={["Date (UTC)", "Uptime", "Rewards", "Allocations", "Task buckets"]} rows={data.daily.slice((selectedPage - 1) * 25, selectedPage * 25).map(row => [formatDate(row.date), formatUptime(row.uptime), formatRewards(row.amountMicros), row.allocationCount.toLocaleString(), row.buckets?.join(", ") || "—"])} empty="No daily records returned for this license in this period." />
    {maxPage > 1 && <nav aria-label="License history pagination" className="flex flex-wrap items-center justify-between gap-3 text-xs"><span>Page {selectedPage} of {maxPage}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={selectedPage <= 1} onClick={() => setPage(selectedPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={selectedPage >= maxPage} onClick={() => setPage(selectedPage + 1)}>Next</Button></div></nav>}
  </div>;
}

export function LicenseHistory({ licenseId, identity, revision, onUnauthorized, initiallyOpened = false, compact = false }: HistoryContext & { licenseId: string; initiallyOpened?: boolean; compact?: boolean }) {
  const [opened, setOpened] = useState(initiallyOpened);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (initiallyOpened) { panel.current?.focus({ preventScroll: true }); panel.current?.scrollIntoView({ block: "start" }); }
  }, [initiallyOpened]);
  const [days, setDays] = useState(30);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseHistoryData> | null>(null);
  const key = [identity, licenseId, days, revision, retry].join(":");
  useEffect(() => {
    if (!opened) { setResult(null); return; }
    return startResourceRead(key, signal => getLicenseHistory(licenseId, days, undefined, signal), setResult, onUnauthorized);
  }, [opened, key, licenseId, days, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  return <section ref={panel} tabIndex={-1} className="history-panel whitespace-normal rounded-xl border border-[var(--border)] p-4 sm:p-6" aria-label="License reward and uptime history">
    {!compact && <><p className="mb-3 break-all text-sm font-semibold">License {licenseId}</p>
    <Button variant="outline" size="sm" onClick={() => setOpened(value => !value)} aria-expanded={opened}>{opened ? "Hide history" : "View reward & uptime history"}</Button></>}
    {opened && <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center gap-3"><label className="chart-control-label"><span>History period</span><select aria-label="License history period" className="ui-select" value={days} onChange={event => setDays(Number(event.target.value))}>{[7, 30, 90, 365].map(value => <option key={value} value={value}>Last {value} days</option>)}</select></label><Button variant="ghost" size="sm" disabled={current?.loading} onClick={() => setRetry(value => value + 1)}>Refresh history</Button></div>
      {!current || current.loading ? <p role="status" className="flex items-center gap-2 py-4 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading license history…</p> : current.error ? <p role="alert" className="state-callout p-4 text-sm">{current.error}</p> : current.data ? <LicenseHistoryContent key={key} data={current.data} /> : null}
    </div>}
  </section>;
}
