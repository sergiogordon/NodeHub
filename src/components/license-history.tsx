import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { getLicenseHistory, getLicenseOwnerHistory, type LicenseHistoryData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate, formatRewardsUsd as formatRewards, utcDay } from "../lib/reward-format";
import { maskIdentifier } from "../lib/license-display";
import { formatRatioPercent, formatUptime } from "../lib/uptime-format";
import { uptimeGeometry } from "../lib/uptime-series";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { LicensePerformanceChart } from "./license-performance-chart";
import { ChartEmpty, ChartHeadline, ChartSkeleton, type ChartConfig } from "./ui/chart";
import { PERCENT_DOMAIN, SeriesChart, type SeriesChartPoint } from "./series-chart";
import { ActivityList, type ActivityPendingSummary, type ActivityShare } from "./activity-list";
import { canEstimateUlo, type LicenseDistribution } from "../lib/license-share";
import { estimateOwnerHistory } from "../lib/license-owner-history";
import { buildLicenseAnalytics, buildLicenseWindowAnalytics, type LicenseAnalytics } from "../lib/license-analytics";

export type HistoryContext = { identity: string; revision: number; onUnauthorized: () => void };

const UPTIME_CONFIG: ChartConfig = { primary: { label: "Uptime", color: "var(--chart-1)" } };

export function UptimeTrend({ data }: { data: LicenseHistoryData }) {
  const geometry = uptimeGeometry(data.daily, data.startDate, data.endDate);
  const start = utcDay(data.startDate);
  const end = utcDay(data.endDate);
  const slots = start !== null && end !== null && end >= start ? Math.round((end - start) / 86400000) + 1 : 1;
  const points: SeriesChartPoint[] = geometry.points.map((point, index) => ({
    key: point.date,
    slot: start === null ? index : Math.round((point.day - start) / 86400000),
    value: point.uptime,
    gapBefore: index > 0 && point.day - geometry.points[index - 1].day !== 86400000,
    label: point.date + ": " + formatUptime(point.uptime),
    title: point.date + ": " + formatUptime(point.uptime),
    xLabel: formatDate(point.date),
    tooltip: { title: formatDate(point.date) + " (UTC)", items: [{ key: "uptime", label: "Uptime", value: formatUptime(point.uptime), series: "primary", indicator: "line" }] },
  }));
  const average = geometry.points.length ? geometry.points.reduce((sum, point) => sum + (point.uptime ?? 0), 0) / geometry.points.length : null;
  return <Card className="chart-panel"><CardHeader><CardTitle>Uptime trend</CardTitle><p className="panel-note mt-1">Daily uptime · UTC dates · {formatDate(data.startDate)} – {formatDate(data.endDate)}</p></CardHeader><CardContent>
    {geometry.points.length ? <>
      <div className="chart-summary"><ChartHeadline label="Average uptime" value={average === null ? "—" : formatUptime(average)} detail={`${geometry.points.length.toLocaleString()} reported days`} /></div>
      <SeriesChart config={UPTIME_CONFIG} ariaLabel="Daily license uptime" points={points} slots={slots} type="area" domain={PERCENT_DOMAIN} height={216} />
    </> : <ChartEmpty>No uptime records returned in this period.</ChartEmpty>}
    <p className="chart-footnote">Gaps mean uptime was not reported for that day, not zero uptime.</p>
  </CardContent></Card>;
}

export function LicenseHistoryContent({ data, distribution, pending, share = "uno" }: { data: LicenseHistoryData; distribution?: LicenseDistribution | null; pending?: ActivityPendingSummary | null; share?: ActivityShare }) {
  const [page, setPage] = useState(1);
  const estimated = share === "ulo";
  const maxPage = Math.max(1, Math.ceil(data.daily.length / 25));
  const selectedPage = Math.min(page, maxPage);
  const taskDays = new Map<string, number>();
  for (const row of data.daily) for (const bucket of new Set(row.buckets ?? [])) taskDays.set(bucket, (taskDays.get(bucket) ?? 0) + 1);
  const taskMix = [...taskDays.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const recentFirst = [...data.daily].sort((left, right) => {
    const leftDay = utcDay(left.date);
    const rightDay = utcDay(right.date);
    if (leftDay === null) return rightDay === null ? 0 : 1;
    if (rightDay === null) return -1;
    return rightDay - leftDay;
  });
  const analytics = buildLicenseAnalytics(data.daily);
  const windows = buildLicenseWindowAnalytics(data.daily, data.endDate, data.days);
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">{[[estimated ? "Estimated ULO rewards" : "Recorded rewards", analytics.totalRewardsMicros === null ? "-" : formatRewards(analytics.totalRewardsMicros)], ["Days with earnings", analytics.returnedDays ? analytics.rewardDays.toLocaleString() : "-"], ["Average reported uptime", formatUptime(analytics.averageUptime)]].map(([label, value]) => <Card className="metric-panel" key={label}><CardContent className="p-4"><p className="metric-label">{label}</p><p className="metric-value mt-2">{value}</p></CardContent></Card>)}</div>
    <p className="panel-note">{estimated ? `Based on a complete owner-allocation read for the selected ${data.days}-day window. Dates without returned owner allocations have no recorded owner reward; uptime remains unknown where unreported.` : `Based on ${data.daily.length} returned daily records in the selected ${data.days}-day window. Missing days and null uptime remain unknown, not zero.`}</p>
    {!data.daily.length ? <Card className="history-empty-state" role="status"><CardContent className="p-5"><p className="metric-label">History unavailable</p><h3 className="mt-2 text-base font-semibold text-[var(--text-strong)]">No reward or uptime records returned for this period.</h3><p className="panel-note mt-2">No daily records returned for this license in this period. NodeHub keeps the empty state compact and will show the full drilldown when Unetwork returns daily history.</p></CardContent></Card> : <>
      <Card className="table-panel"><CardHeader><CardTitle>Activity</CardTitle><p className="panel-note">Most recent UTC days first. Days without earnings stay visible as gaps in the record.</p></CardHeader><CardContent><ActivityList days={recentFirst} empty="No daily records returned for this license in this period." alreadyEstimated={estimated} distribution={distribution} pending={pending} /></CardContent></Card>
      <Card className="table-panel" aria-label="License window comparison"><CardHeader><CardTitle>{estimated ? "Estimated ULO window comparison" : "Window comparison"}</CardTitle><p className="panel-note">{estimated ? "Current-split ULO estimates and reported uptime for each loaded window." : "Exact reward and uptime summaries from returned daily records."} A longer comparison stays unavailable until that period is loaded.</p></CardHeader><CardContent><dl className="grid gap-3 sm:grid-cols-3">{windows.map(window => <div key={window.label} className="metric-inset rounded-xl border border-[var(--border)] p-4"><dt className="metric-label">{window.label}</dt><dd className="metric-value mt-2 text-xl">{window.analytics?.totalRewardsMicros === null || !window.analytics ? "-" : formatRewards(window.analytics.totalRewardsMicros)}</dd><dd className="panel-note mt-2">{!window.analytics ? `Load the ${window.days}-day history` : `${window.analytics.rewardDays.toLocaleString()} earning days · ${formatUptime(window.analytics.averageUptime)} avg uptime`}</dd></div>)}</dl></CardContent></Card>
      <PerformanceAnalytics analytics={analytics} estimated={estimated} />
      <LicensePerformanceChart data={data} rewardLabel={estimated ? "Estimated ULO rewards" : undefined} />
      <Card className="table-panel"><CardHeader><CardTitle>Task mix</CardTitle><p className="panel-note">Provider activity categories observed on returned days. A category is counted once per day; this is not a task-volume estimate.</p></CardHeader><CardContent>{taskMix.length ? <div className="flex flex-wrap gap-2">{taskMix.map(([bucket, days]) => <Badge key={bucket} variant="muted">{bucket} · {days.toLocaleString()} {days === 1 ? "day" : "days"}</Badge>)}</div> : <p className="text-sm text-[var(--text-muted)]">No task categories were returned for this period.</p>}</CardContent></Card>
      <DataTable label="License daily history" headers={["Date (UTC)", "Uptime", estimated ? "ULO estimate (USD)" : "Rewards", "Allocations", "Task buckets"]} rows={recentFirst.slice((selectedPage - 1) * 25, selectedPage * 25).map(row => [formatDate(row.date), formatUptime(row.uptime), formatRewards(row.amountMicros), row.allocationCount.toLocaleString(), row.buckets?.join(", ") || "-"])} empty="No daily records returned for this license in this period." />
      {maxPage > 1 && <nav aria-label="License history pagination" className="flex flex-wrap items-center justify-between gap-3 text-xs"><span>Page {selectedPage} of {maxPage}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={selectedPage <= 1} onClick={() => setPage(selectedPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={selectedPage >= maxPage} onClick={() => setPage(selectedPage + 1)}>Next</Button></div></nav>}
    </>}
  </div>;
}

function PerformanceAnalytics({ analytics, estimated = false }: { analytics: LicenseAnalytics; estimated?: boolean }) {
  const dayLabel = (row: LicenseAnalytics["bestDay"]) => row ? formatDate(row.date) : "—";
  const rewardLabel = (row: LicenseAnalytics["bestDay"]) => row ? formatRewards(row.rewardsMicros) : "—";
  const streakLabel = (value: number) => value.toLocaleString() + (value === 1 ? " day" : " days");
  return <Card className="table-panel" aria-label="License performance analytics">
    <CardHeader><CardTitle>{estimated ? "Estimated ULO performance analytics" : "Performance analytics"}</CardTitle><p className="panel-note">{estimated ? "Reward amounts use the current split applied to owner allocations; historical splits may differ." : "Derived from the returned daily records for this license. These summaries do not fill gaps or estimate unreturned days."}</p></CardHeader>
    <CardContent>
      <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="metric-label">{estimated ? "Estimated ULO rewards" : "Recorded rewards"}</dt><dd className="metric-value mt-2 text-xl">{analytics.totalRewardsMicros === null ? "-" : formatRewards(analytics.totalRewardsMicros)}</dd></div>
        <div><dt className="metric-label">Average / returned day</dt><dd className="metric-value mt-2 text-xl">{analytics.averageRewardsMicros === null ? "—" : formatRewards(analytics.averageRewardsMicros)}</dd></div>
        <div><dt className="metric-label">Average / earning day</dt><dd className="metric-value mt-2 text-xl">{analytics.averageRewardsPerEarningDayMicros === null ? "—" : formatRewards(analytics.averageRewardsPerEarningDayMicros)}</dd></div>
        <div><dt className="metric-label">Best earning day</dt><dd className="mt-2 text-sm font-semibold tabular-nums text-[var(--text-strong)]">{dayLabel(analytics.bestDay)}<span className="mt-1 block font-normal text-[var(--text-muted)]">{rewardLabel(analytics.bestDay)}</span></dd></div>
        <div><dt className="metric-label">Lowest earning day</dt><dd className="mt-2 text-sm font-semibold tabular-nums text-[var(--text-strong)]">{dayLabel(analytics.worstDay)}<span className="mt-1 block font-normal text-[var(--text-muted)]">{rewardLabel(analytics.worstDay)}</span></dd></div>
        <div><dt className="metric-label">Earning days</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{analytics.returnedDays ? analytics.rewardDays.toLocaleString() : "—"}<span className="ml-1 text-xs font-normal text-[var(--text-muted)]">of {analytics.returnedDays.toLocaleString()} returned</span></dd></div>
        <div><dt className="metric-label">Earning-day rate</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{formatRatioPercent(analytics.returnedDays ? analytics.rewardDays / analytics.returnedDays : null)}<span className="mt-1 block text-xs font-normal text-[var(--text-muted)]">Positive reward / returned day</span></dd></div>
        <div><dt className="metric-label">Current earning streak</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{analytics.returnedDays ? streakLabel(analytics.currentEarningStreak) : "—"}</dd></div>
        <div><dt className="metric-label">Longest earning streak</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{analytics.returnedDays ? streakLabel(analytics.longestEarningStreak) : "—"}</dd></div>
        <div><dt className="metric-label">Average reported uptime</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{formatUptime(analytics.averageUptime)}<span className="mt-1 block text-xs font-normal text-[var(--text-muted)]">{analytics.uptimeDays.toLocaleString()} of {analytics.returnedDays.toLocaleString()} days reported</span></dd></div>
        <div><dt className="metric-label">Best / lowest uptime</dt><dd className="mt-2 text-sm font-semibold tabular-nums text-[var(--text-strong)]">{formatUptime(analytics.bestUptime)}<span className="mx-1 font-normal text-[var(--text-muted)]">/</span>{formatUptime(analytics.worstUptime)}</dd></div>
        <div><dt className="metric-label">Total allocations</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{analytics.returnedDays ? analytics.totalAllocations.toLocaleString() : "—"}<span className="mt-1 block text-xs font-normal text-[var(--text-muted)]">{analytics.averageAllocations === null ? "—" : analytics.averageAllocations.toFixed(2)} average / returned day</span></dd></div>
        <div><dt className="metric-label">Uptime coverage</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{analytics.uptimeCoverage === null ? "—" : (analytics.uptimeCoverage * 100).toFixed(2) + "%"}<span className="mt-1 block text-xs font-normal text-[var(--text-muted)]">Missing days remain unreported</span></dd></div>
      </dl>
      {analytics.topDays.length > 0 && <details className="mt-6 border-t border-[var(--border-soft)] pt-4 text-sm"><summary className="min-h-11 cursor-pointer py-3 font-medium text-[var(--text-strong)]">View top earning days</summary><DataTable label="Top earning days" headers={["Date (UTC)", "Rewards (USD)", "Uptime", "Allocations"]} rows={analytics.topDays.map(row => [formatDate(row.date), formatRewards(row.rewardsMicros), formatUptime(row.uptime), row.allocationCount.toLocaleString()])} /></details>}
    </CardContent>
  </Card>;
}

export function LicenseHistory({ licenseId, identity, revision, onUnauthorized, initiallyOpened = false, compact = false, distribution, pending }: HistoryContext & { licenseId: string; initiallyOpened?: boolean; compact?: boolean; distribution?: LicenseDistribution | null; pending?: ActivityPendingSummary | null }) {
  const [opened, setOpened] = useState(initiallyOpened);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (initiallyOpened && !compact) { panel.current?.focus({ preventScroll: true }); panel.current?.scrollIntoView({ block: "start" }); }
  }, [compact, initiallyOpened]);
  const [days, setDays] = useState(30);
  const [shareSelection, setShareSelection] = useState<{ identity: string; licenseId: string; view: ActivityShare }>({ identity, licenseId, view: "uno" });
  const share = shareSelection.identity === identity && shareSelection.licenseId === licenseId ? shareSelection.view : "uno";
  const estimateAvailable = canEstimateUlo(distribution);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseHistoryData> | null>(null);
  const [ownerResult, setOwnerResult] = useState<Resource<LicenseHistoryData> | null>(null);
  const readIdentity = [identity, licenseId, days, revision].join(":");
  const ownerIdentity = readIdentity + ":owner";
  const resultRef = useRef<Resource<LicenseHistoryData> | null>(null);
  resultRef.current = result;
  useEffect(() => {
    if (!opened) { setResult(null); return; }
    return startResourceRead(readIdentity, signal => getLicenseHistory(licenseId, days, undefined, signal), setResult, onUnauthorized, { previous: resultRef.current });
  }, [opened, readIdentity, retry, licenseId, days, onUnauthorized]);
  useEffect(() => {
    if (!opened || share !== "ulo" || !estimateAvailable) return;
    return startResourceRead(ownerIdentity, signal => getLicenseOwnerHistory(licenseId, days, undefined, signal), setOwnerResult, onUnauthorized);
  }, [opened, share, estimateAvailable, ownerIdentity, retry, licenseId, days, onUnauthorized]);
  const current = result?.identity === readIdentity ? result : null;
  const reportedData = current?.data ?? null;
  const ownerCurrent = ownerResult?.identity === ownerIdentity ? ownerResult : null;
  const selectedResource = share === "ulo" ? ownerCurrent : current;
  const selectedData = share === "ulo"
    ? ownerCurrent?.data && estimateAvailable ? estimateOwnerHistory(ownerCurrent.data, reportedData, distribution) : null
    : reportedData;
  const refreshing = selectedResource?.refreshing === true;
  const retryHistory = () => setRetry(value => value + 1);
  const chooseShare = (view: ActivityShare) => setShareSelection({ identity, licenseId, view });
  return <section ref={panel} tabIndex={-1} className="history-panel whitespace-normal rounded-xl border border-[var(--border)] p-4 sm:p-6" aria-label="License reward and uptime history">
    {!compact && <><p className="mb-3 break-all text-sm font-semibold">License {maskIdentifier(licenseId, true, 8, 6)}</p>
      <Button variant="outline" size="sm" onClick={() => setOpened(value => !value)} aria-expanded={opened}>{opened ? "Hide history" : "View reward & uptime history"}</Button></>}
    {opened && <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="chart-control-label"><span>History period</span><select aria-label="License history period" className="ui-select" value={days} onChange={event => setDays(Number(event.target.value))}>{[1, 7, 30, 90, 365].map(value => <option key={value} value={value}>{value === 1 ? "1 day (UTC)" : `Last ${value} days`}</option>)}</select></label>
        <div className="license-window-tabs" role="group" aria-label="Earnings perspective">
          <button type="button" aria-pressed={share === "uno"} onClick={() => chooseShare("uno")}>UNO</button>
          <button type="button" aria-pressed={share === "ulo"} disabled={!estimateAvailable} onClick={() => chooseShare("ulo")}>ULO estimate</button>
        </div>
        <Button variant="ghost" size="sm" disabled={selectedResource?.loading} onClick={retryHistory}>Refresh history</Button>
      </div>
      <p className="panel-note">{share === "ulo" && estimateAvailable
        ? `ULO estimate = owner incentives × ${distribution.uloPercentage}/${distribution.unoPercentage}, grouped by completion date (UTC), using the current ${distribution.unoPercentage}% UNO / ${distribution.uloPercentage}% ULO ${distribution.source === "active-lease" ? "active lease" : "license default"} split for every selected date. Historical splits and actual operator credits may differ. Pending unlocks are reported UNO amounts.`
        : "UNO shows the existing provider daily totals. ULO estimates use owner incentive allocations grouped by completion date (UTC), so their source may differ from the daily totals. Lifetime and rolling metrics above remain provider-reported."}</p>
      {!estimateAvailable && <p className="panel-note" role="status">ULO estimate unavailable: a valid recorded split with a nonzero UNO share is required.</p>}
      {share === "ulo" && ownerCurrent?.data?.daily.length === 0 && <p className="panel-note" role="status">No license-owner incentives returned for this period.</p>}
      {share === "ulo" && !estimateAvailable ? null
        : !selectedResource || (!selectedData && selectedResource.loading) ? <div><p role="status" className="flex items-center gap-2 py-4 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />{share === "ulo" ? "Loading owner incentives for the ULO estimate…" : "Loading license history…"}</p><ChartSkeleton height={220} /></div>
          : selectedResource.error && !selectedData ? <div role="alert" className="state-callout p-4 text-sm"><p>{share === "ulo" ? "Owner incentives could not be fully loaded. ULO estimate is unavailable." : selectedResource.error}</p><Button className="mt-3" variant="outline" size="sm" onClick={retryHistory}>Retry history</Button></div>
            : selectedData ? <div>
              {refreshing && <p role="status" className="mb-3 flex items-center gap-2 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Refreshing license history…</p>}
              {selectedResource.refreshError && <div role="alert" className="state-callout mb-3 p-3 text-sm"><span>{selectedResource.refreshError}</span><Button className="ml-3" variant="outline" size="sm" disabled={selectedResource.loading} onClick={retryHistory}>Retry history</Button></div>}
              <LicenseHistoryContent key={readIdentity} data={selectedData} share={share} distribution={distribution} pending={pending} />
            </div> : null}
    </div>}
  </section>;
}
