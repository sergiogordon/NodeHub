import { Activity, CalendarDays, Gauge, Trophy, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { NetworkAnalytics } from "./network-analytics";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { EarningLicenses } from "./earning-licenses";
import { DataTable } from "./data-table";
import type { DashboardSummary, StatisticsOverview } from "../lib/bff-client";
import { formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { EarningLicenseCounts } from "../lib/bff-client";

const shortId = (value: string) => value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;

function TrendStat({ label, value, detail, icon: Icon }: { label: string; value: string; detail: string; icon: LucideIcon }) {
  return <div className="metric-inset rounded-xl border border-[var(--border)] p-4">
    <div className="flex items-start justify-between gap-3"><p className="metric-label">{label}</p><span className="stat-rail-icon" aria-hidden="true"><Icon size={15} /></span></div>
    <p className="metric-value mt-3 text-xl tabular-nums">{value}</p>
    <p className="panel-note mt-2">{detail}</p>
  </div>;
}

function UptimeSummary({ fleet }: { fleet: StatisticsOverview["fleetSummary"][number] | undefined }) {
  return <Card className="table-panel">
    <CardHeader><CardTitle>Fleet uptime snapshot</CardTitle><p className="panel-note">Current aggregate uptime returned by Unetwork. Historical uptime is available per license below.</p></CardHeader>
    <CardContent>
      <dl className="grid gap-5 sm:grid-cols-3">
        <div><dt className="metric-label">Average</dt><dd className="metric-value mt-2 text-2xl">{formatUptime(fleet?.avgUptime)}</dd></div>
        <div><dt className="metric-label">Best reported</dt><dd className="metric-value mt-2 text-2xl">{formatUptime(fleet?.bestUptime)}</dd></div>
        <div><dt className="metric-label">Lowest reported</dt><dd className="metric-value mt-2 text-2xl">{formatUptime(fleet?.worstUptime)}</dd></div>
      </dl>
      <p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">No fleet-wide daily uptime series is claimed unless Unetwork returns one. Select a license to inspect its recorded uptime and reward history.</p>
    </CardContent>
  </Card>;
}

function LicenseTrendPicker({ performance, historyContext }: { performance: StatisticsOverview["licensePerformance"]; historyContext: HistoryContext }) {
  const choices = performance.filter(row => typeof row.licenseId === "string");
  const [selectedId, setSelectedId] = useState<string | null>(() => choices[0]?.licenseId ?? null);
  useEffect(() => {
    if (selectedId && choices.some(row => row.licenseId === selectedId)) return;
    setSelectedId(choices[0]?.licenseId ?? null);
  }, [performance, selectedId]);
  const selected = choices.find(row => row.licenseId === selectedId);
  return <Card className="table-panel">
    <CardHeader><CardTitle>License uptime &amp; reward history</CardTitle><p className="panel-note">Choose a license from the current fleet-performance page for a full daily drilldown. Missing days stay unreported.</p></CardHeader>
    <CardContent>
      {!choices.length ? <p className="py-8 text-sm text-[var(--text-muted)]">No license identifiers were returned on this page, so per-license history cannot be selected.</p> : <>
        <label className="chart-control-label block max-w-xl"><span className="block">License</span><select aria-label="Select a license for trend history" className="ui-select mt-2 min-h-11 w-full" value={selectedId ?? ""} onChange={event => setSelectedId(event.target.value)}>{choices.map(row => <option key={row.licenseId} value={row.licenseId}>{row.alias || shortId(row.licenseId!)}</option>)}</select></label>
        <p className="panel-note mt-3">{selected ? `${selected.alias || shortId(selected.licenseId!)} · ${formatUptime(selected.uptime7d)} 7D uptime · ${formatRewards(selected.ups7dMicros)} in the 7D window` : "Select a returned license."}</p>
        {selected && <div className="mt-5"><LicenseHistory key={selected.licenseId} licenseId={selected.licenseId!} initiallyOpened compact {...historyContext} /></div>}
      </>}
    </CardContent>
  </Card>;
}

function PerformanceHighlights({ performance }: { performance: StatisticsOverview["licensePerformance"] }) {
  const returned = performance.filter(row => typeof row.licenseId === "string" && Number.isSafeInteger(row.ups7dMicros));
  const topRewards = returned.slice().sort((a, b) => b.ups7dMicros - a.ups7dMicros || (a.alias ?? "").localeCompare(b.alias ?? "")).slice(0, 5);
  const lowestUptime = returned.filter(row => typeof row.uptime7d === "number" && Number.isFinite(row.uptime7d)).slice().sort((a, b) => a.uptime7d! - b.uptime7d! || b.ups7dMicros - a.ups7dMicros).slice(0, 5);
  const name = (row: StatisticsOverview["licensePerformance"][number]) => row.alias || shortId(row.licenseId!);
  const rewardRows = topRewards.map(row => [<span className="block max-w-52 truncate" title={row.licenseId}>{name(row)}</span>, formatRewards(String(row.ups7dMicros)), formatUptime(row.uptime7d)]);
  const uptimeRows = lowestUptime.map(row => [<span className="block max-w-52 truncate" title={row.licenseId}>{name(row)}</span>, formatUptime(row.uptime7d), formatRewards(String(row.ups7dMicros))]);
  return <Card className="table-panel">
    <CardHeader><CardTitle>Fleet performance highlights</CardTitle><p className="panel-note">Quick comparisons derived from the currently returned performance page. They are not a whole-fleet ranking until every page has loaded.</p></CardHeader>
    <CardContent>{!returned.length ? <p className="py-8 text-sm text-[var(--text-muted)]">No complete license performance rows are available for comparison.</p> : <div className="grid gap-6 xl:grid-cols-2">
      <div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Top 7D rewards</h3><DataTable label="Top 7D rewards" headers={["License", "Rewards (USD)", "7D uptime"]} rows={rewardRows} empty="No complete reward rows returned." /></div>
      <div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Lowest reported uptime</h3><DataTable label="Lowest reported uptime" headers={["License", "7D uptime", "7D rewards (USD)"]} rows={uptimeRows} empty="No uptime values returned." /></div>
    </div>}<p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">Use the fleet pagination below to inspect additional returned pages; missing or invalid values remain excluded rather than treated as zero.</p></CardContent>
  </Card>;
}

export function Trends({ summary, summaryMissing, statistics, historyContext }: { summary: DashboardSummary; summaryMissing: string[]; statistics: StatisticsOverview; historyContext: HistoryContext }) {
  const fleet = statistics.fleetSummary[0];
  const [earningCounts, setEarningCounts] = useState<EarningLicenseCounts | null>(null);
  const earningCountValue = earningCounts ? earningCounts.last24h.toLocaleString() : "On demand";
  const earningCountDetail = earningCounts ? `Past 24 hours · 7D ${earningCounts.last7Days.toLocaleString()} · 30D ${earningCounts.last30Days.toLocaleString()}` : "Run the complete scan below";
  return <div className="space-y-5">
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Trend summary">
      <TrendStat label="Today’s rewards" value={formatRewards(summary.rewardWindows?.todayMicros)} detail="Provider UTC-day total" icon={CalendarDays} />
      <TrendStat label="Last 7 days" value={formatRewards(summary.rewardWindows?.last7DaysMicros)} detail="Account reward window" icon={Activity} />
      <TrendStat label="Earning-license count" value={earningCountValue} detail={earningCountDetail} icon={Trophy} />
      <TrendStat label="Average uptime" value={formatUptime(fleet?.avgUptime)} detail="Current fleet snapshot" icon={Gauge} />
    </section>
    <Trend daily={summary.daily} unavailable={summaryMissing.includes("rewards.daily-statistics")} />
    <EarningLicenses {...historyContext} onCountsChange={setEarningCounts} daily={summary.daily} rewardWindows={summary.rewardWindows} dailyUnavailable={summaryMissing.includes("rewards.daily-statistics")} />
    <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]"><UptimeSummary fleet={fleet} /><NetworkAnalytics data={statistics} /></div>
    <PerformanceHighlights performance={statistics.licensePerformance} />
    <LicenseTrendPicker performance={statistics.licensePerformance} historyContext={historyContext} />
  </div>;
}
