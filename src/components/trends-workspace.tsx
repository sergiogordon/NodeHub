import { MetricStrip } from "./metric-strip";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { NetworkAnalytics } from "./network-analytics";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { EarningLicenses } from "./earning-licenses";
import type { DashboardSummary, StatisticsOverview } from "../lib/bff-client";
import { formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { EarningLicenseCounts, FleetPerformanceScan as FleetPerformanceScanResult } from "../lib/bff-client";
import { PerformanceHighlights } from "./performance-highlights";
import { FleetPerformanceScan } from "./fleet-performance-scan";
import { RewardAnalytics } from "./reward-analytics";
import { useOperatorContext } from "../lib/operator-context";

const shortId = (value: string) => value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;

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

function LicenseTrendPicker({ performance, historyContext, complete = false }: { performance: StatisticsOverview["licensePerformance"]; historyContext: HistoryContext; complete?: boolean }) {
  const choices = performance.filter(row => typeof row.licenseId === "string");
  const { context, updateContext } = useOperatorContext();
  const [selectedId, setSelectedId] = useState<string | null>(() => context.licenseId ?? choices[0]?.licenseId ?? null);
  useEffect(() => {
    if (context.licenseId && choices.some(row => row.licenseId === context.licenseId)) { setSelectedId(context.licenseId); return; }
    if (selectedId && choices.some(row => row.licenseId === selectedId)) return;
    setSelectedId(choices[0]?.licenseId ?? null);
  }, [context.licenseId, performance, selectedId]);
  const selected = choices.find(row => row.licenseId === selectedId);
  return <Card className="table-panel">
    <CardHeader><CardTitle>License uptime &amp; reward history</CardTitle><p className="panel-note">{complete ? "Choose any license from the complete ownership-checked scan for a full daily drilldown." : "Choose a license from the current fleet-performance page for a full daily drilldown. Run the complete scan below to select from the entire returned fleet."} Missing days stay unreported.</p></CardHeader>
    <CardContent>
      {!choices.length ? <p className="py-8 text-sm text-[var(--text-muted)]">No license identifiers were returned on this page, so per-license history cannot be selected.</p> : <>
        <label className="chart-control-label block max-w-xl"><span className="block">License</span><select aria-label="Select a license for trend history" className="ui-select mt-2 min-h-11 w-full" value={selectedId ?? ""} onChange={event => { setSelectedId(event.target.value); updateContext({ licenseId: event.target.value || null }); }}>{choices.map(row => <option key={row.licenseId} value={row.licenseId}>{row.alias || shortId(row.licenseId!)}</option>)}</select></label>
        <p className="panel-note mt-3">{selected ? `${selected.alias || shortId(selected.licenseId!)} · ${formatUptime(selected.uptime7d)} 7D uptime · ${formatRewards(selected.ups7dMicros)} in the 7D window` : "Select a returned license."}</p>
        {selected && <div className="mt-5"><LicenseHistory key={selected.licenseId} licenseId={selected.licenseId!} initiallyOpened compact {...historyContext} /></div>}
      </>}
    </CardContent>
  </Card>;
}

export function Trends({ summary, summaryMissing, statistics, historyContext }: { summary: DashboardSummary; summaryMissing: string[]; statistics: StatisticsOverview; historyContext: HistoryContext }) {
  const fleet = statistics.fleetSummary[0];
  const [earningCounts, setEarningCounts] = useState<EarningLicenseCounts | null>(null);
  const [fleetScan, setFleetScan] = useState<FleetPerformanceScanResult | null>(null);
  const earningCountValue = earningCounts ? earningCounts.last24h.toLocaleString() : "On demand";
  const earningCountDetail = earningCounts ? `Past 24 hours · 7D ${earningCounts.last7Days.toLocaleString()} · 30D ${earningCounts.last30Days.toLocaleString()}` : "Run the complete scan below";
  return <div className="space-y-5">
    <MetricStrip label="Trend summary" items={[
      { label: "Today’s rewards", value: formatRewards(summary.rewardWindows?.todayMicros), details: ["Provider UTC-day total"] },
      { label: "Last 7 days", value: formatRewards(summary.rewardWindows?.last7DaysMicros), details: ["Account reward window"] },
      { label: "Earning-license count", value: earningCountValue, details: [earningCountDetail] },
      { label: "Average uptime", value: formatUptime(fleet?.avgUptime), details: ["Current fleet snapshot"] },
    ]} />
    <Trend daily={summary.daily} earningHistory={earningCounts?.history} unavailable={summaryMissing.includes("rewards.daily-statistics")} />
    <RewardAnalytics daily={summary.daily} />
    <EarningLicenses {...historyContext} onCountsChange={setEarningCounts} daily={summary.daily} rewardWindows={summary.rewardWindows} dailyUnavailable={summaryMissing.includes("rewards.daily-statistics")} />
    <div className="trends-network-row"><UptimeSummary fleet={fleet} /><NetworkAnalytics data={statistics} /></div>
    <PerformanceHighlights performance={statistics.licensePerformance} />
    <FleetPerformanceScan {...historyContext} onData={setFleetScan} />
    <LicenseTrendPicker performance={fleetScan?.rows ?? statistics.licensePerformance} complete={Boolean(fleetScan)} historyContext={historyContext} />
  </div>;
}
