import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { getLicenseHistory, getLicenseOwnerHistory, type LicenseHistoryData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate, formatRewardsUsd as formatRewards, utcDay } from "../lib/reward-format";
import { maskIdentifier } from "../lib/license-display";
import { formatRatioPercent, formatUptime } from "../lib/uptime-format";
import { uptimeGeometry } from "../lib/uptime-series";
import { Button } from "./ui/button";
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

const ACTIVITY_PREVIEW_DAYS = 8;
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

/** One flat section: heading, one-line note, then content. Sections are separated by a rule, never boxed. */
export function TrendsBlock({ title, note, aside, label, children }: { title: string; note?: string; aside?: ReactNode; label?: string; children: ReactNode }) {
  return <section className="trends-block" aria-label={label}>
    <header className="trends-block-head"><div><h3>{title}</h3>{note && <p className="panel-note">{note}</p>}</div>{aside}</header>
    {children}
  </section>;
}

/** A collapsed section: the summary carries the title, the note and content open in place. */
export function FoldedBlock({ title, note, label, hint, children }: { title: string; note?: string; aside?: ReactNode; label?: string; /** One-line result shown beside the title while the section is closed. */ hint?: string; children: ReactNode }) {
  return <details className="trends-disclosure trends-fold" aria-label={label}>
    <summary>{title}{hint && <span className="trends-fold-note">{hint}</span>}</summary>
    <div className="trends-block">{note && <p className="panel-note">{note}</p>}{children}</div>
  </details>;
}

/** A ruled grid of figures: dividers only, one label / value / detail rhythm. */
export function TrendsStats({ children, label }: { children: ReactNode; label?: string }) {
  return <dl className="trends-stats" aria-label={label}>{children}</dl>;
}

export function TrendsStat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return <div className="trends-stat"><dt>{label}</dt><dd className="trends-stat-value">{value}</dd>{note != null && note !== false && <dd className="trends-stat-note">{note}</dd>}</div>;
}

export function LicenseHistoryContent({ data, distribution, pending, share = "uno", foldDetails = false }: { data: LicenseHistoryData; distribution?: LicenseDistribution | null; pending?: ActivityPendingSummary | null; share?: ActivityShare; /** Trends: cap Activity at a few days and fold the secondary sections. */ foldDetails?: boolean }) {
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
  // The two averages only get a second line when they actually differ.
  const earningDayAverage = analytics.averageRewardsPerEarningDayMicros !== null && analytics.averageRewardsPerEarningDayMicros !== analytics.averageRewardsMicros ? `${formatRewards(analytics.averageRewardsPerEarningDayMicros)} on earning days` : null;
  const Block = foldDetails ? FoldedBlock : TrendsBlock;
  const SummaryBlock = Block;
  const summaryHint = foldDetails && analytics.totalRewardsMicros !== null ? `${formatRewards(analytics.totalRewardsMicros)} · ${formatUptime(analytics.averageUptime)} uptime` : undefined;
  return <div className="trends-blocks">
    <SummaryBlock title="Summary" hint={summaryHint} note={estimated ? `From a complete owner-allocation read for the last ${data.days} days. Days with no owner allocation have no recorded reward; uptime stays blank where it was not reported.` : `Records for ${data.daily.length.toLocaleString()} of the last ${data.days} ${data.days === 1 ? "day" : "days"}. Days with no record are unavailable, not zero.`}>
      <TrendsStats label="License summary">
        <TrendsStat label={estimated ? "Estimated ULO rewards" : "Rewards"} value={analytics.totalRewardsMicros === null ? "-" : formatRewards(analytics.totalRewardsMicros)} />
        <TrendsStat label="Average / day" value={analytics.averageRewardsMicros === null ? "—" : formatRewards(analytics.averageRewardsMicros)} note={earningDayAverage} />
        <TrendsStat label="Days with earnings" value={analytics.returnedDays ? analytics.rewardDays.toLocaleString() : "-"} note={analytics.returnedDays ? `of ${analytics.returnedDays.toLocaleString()} with records` : undefined} />
        <TrendsStat label="Average uptime" value={formatUptime(analytics.averageUptime)} note={analytics.returnedDays ? `${analytics.uptimeDays.toLocaleString()} of ${analytics.returnedDays.toLocaleString()} days reported` : undefined} />
      </TrendsStats>
    </SummaryBlock>
    {!data.daily.length ? <Card className="history-empty-state" role="status"><CardContent className="p-5"><p className="metric-label">History unavailable</p><h3 className="mt-2 text-base font-semibold text-[var(--text-strong)]">No reward or uptime records returned for this period.</h3><p className="panel-note mt-2">No daily records returned for this license in this period.</p></CardContent></Card> : <>
      <LicensePerformanceChart data={data} rewardLabel={estimated ? "Estimated ULO rewards" : undefined} fold={foldDetails} />
      <Block title={estimated ? "Estimated ULO window comparison" : "Window comparison"} label="License window comparison" note={estimated ? "Current-split ULO estimates and uptime for each loaded window." : "Rewards and uptime for each loaded window. Longer windows appear once that history is loaded."}>
        <TrendsStats>{windows.map(window => <TrendsStat key={window.label} label={window.label} value={window.analytics?.totalRewardsMicros === null || !window.analytics ? "-" : formatRewards(window.analytics.totalRewardsMicros)} note={!window.analytics ? `Load the ${window.days}-day history` : `${window.analytics.rewardDays.toLocaleString()} earning ${window.analytics.rewardDays === 1 ? "day" : "days"} · ${formatUptime(window.analytics.averageUptime)} uptime`} />)}</TrendsStats>
      </Block>
      <TrendsBlock title="Activity" note="Most recent days first.">
        <ActivityList days={recentFirst} empty="No daily records returned for this license in this period." alreadyEstimated={estimated} distribution={distribution} pending={pending} initialLimit={foldDetails ? ACTIVITY_PREVIEW_DAYS : undefined} />
      </TrendsBlock>
      <PerformanceAnalytics analytics={analytics} estimated={estimated} fold={foldDetails} />
      <Block title="Task mix" note="Task categories seen on days with a record. Each counts once per day, so this is not task volume.">
        {taskMix.length ? <ul className="trends-inline-list" aria-label="Task categories">{taskMix.map(([bucket, days]) => <li key={bucket}>{bucket} · {days.toLocaleString()} {days === 1 ? "day" : "days"}</li>)}</ul> : <p className="trends-empty">No task categories were returned for this period.</p>}
      </Block>
      <details className="trends-disclosure">
        <summary>View daily table</summary>
        <DataTable label="License daily history" headers={["Date (UTC)", "Uptime", estimated ? "ULO estimate (USD)" : "Rewards", "Allocations", "Task buckets"]} rows={recentFirst.slice((selectedPage - 1) * 25, selectedPage * 25).map(row => [formatDate(row.date), formatUptime(row.uptime), formatRewards(row.amountMicros), row.allocationCount.toLocaleString(), row.buckets?.join(", ") || "-"])} empty="No daily records returned for this license in this period." />
        {maxPage > 1 && <nav aria-label="License history pagination" className="trends-pager"><span>Page {selectedPage} of {maxPage}</span><div><Button variant="outline" size="sm" disabled={selectedPage <= 1} onClick={() => setPage(selectedPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={selectedPage >= maxPage} onClick={() => setPage(selectedPage + 1)}>Next</Button></div></nav>}
      </details>
    </>}
  </div>;
}

function PerformanceAnalytics({ analytics, estimated = false, fold = false }: { analytics: LicenseAnalytics; estimated?: boolean; fold?: boolean }) {
  const Block = fold ? FoldedBlock : TrendsBlock;
  const dayLabel = (row: LicenseAnalytics["bestDay"]) => row ? formatDate(row.date) : "—";
  const rewardLabel = (row: LicenseAnalytics["bestDay"]) => row ? formatRewards(row.rewardsMicros) : "—";
  const streakLabel = (value: number) => value.toLocaleString() + (value === 1 ? " day" : " days");
  return <Block title={estimated ? "Estimated ULO performance analytics" : "Performance analytics"} label="License performance analytics" note={estimated ? "Uses the current split applied to owner allocations; past splits may differ." : "Calculated from the days with records. Gaps are not filled in."}>
    <TrendsStats>
      <TrendsStat label="Best earning day" value={rewardLabel(analytics.bestDay)} note={dayLabel(analytics.bestDay)} />
      <TrendsStat label="Lowest earning day" value={rewardLabel(analytics.worstDay)} note={dayLabel(analytics.worstDay)} />
      <TrendsStat label="Earning-day rate" value={formatRatioPercent(analytics.returnedDays ? analytics.rewardDays / analytics.returnedDays : null)} note={`${analytics.rewardDays.toLocaleString()} of ${analytics.returnedDays.toLocaleString()} days with a positive reward`} />
      <TrendsStat label="Total allocations" value={analytics.returnedDays ? analytics.totalAllocations.toLocaleString() : "—"} note={`${analytics.averageAllocations === null ? "—" : analytics.averageAllocations.toFixed(2)} per day`} />
      <TrendsStat label="Current earning streak" value={analytics.returnedDays ? streakLabel(analytics.currentEarningStreak) : "—"} />
      <TrendsStat label="Longest earning streak" value={analytics.returnedDays ? streakLabel(analytics.longestEarningStreak) : "—"} />
      <TrendsStat label="Best / lowest uptime" value={<>{formatUptime(analytics.bestUptime)}<span className="trends-stat-sep"> / </span>{formatUptime(analytics.worstUptime)}</>} />
      <TrendsStat label="Uptime coverage" value={analytics.uptimeCoverage === null ? "—" : (analytics.uptimeCoverage * 100).toFixed(2) + "%"} note="Days with an uptime report" />
    </TrendsStats>
    {analytics.topDays.length > 0 && <details className="trends-disclosure"><summary>View top earning days</summary><DataTable label="Top earning days" headers={["Date (UTC)", "Rewards (USD)", "Uptime", "Allocations"]} rows={analytics.topDays.map(row => [formatDate(row.date), formatRewards(row.rewardsMicros), formatUptime(row.uptime), row.allocationCount.toLocaleString()])} /></details>}
  </Block>;
}

export function LicenseHistory({ licenseId, identity, revision, onUnauthorized, initiallyOpened = false, compact = false, foldDetails = false, distribution, pending }: HistoryContext & { licenseId: string; initiallyOpened?: boolean; compact?: boolean; foldDetails?: boolean; distribution?: LicenseDistribution | null; pending?: ActivityPendingSummary | null }) {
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
  return <section ref={panel} tabIndex={-1} className={compact ? "trends-history-panel" : "history-panel whitespace-normal rounded-xl border border-[var(--border)] p-4 sm:p-6"} aria-label="License reward and uptime history">
    {!compact && <><p className="mb-3 break-all text-sm font-semibold">License {maskIdentifier(licenseId, true, 8, 6)}</p>
      <Button variant="outline" size="sm" onClick={() => setOpened(value => !value)} aria-expanded={opened}>{opened ? "Hide history" : "View reward & uptime history"}</Button></>}
    {opened && <div className={compact ? "trends-history-stack" : "mt-4 space-y-4"}>
      <div className="trends-history-controls">
        <label className="trends-field"><span>History period</span><select aria-label="License history period" className="ui-select" value={days} onChange={event => setDays(Number(event.target.value))}>{[1, 7, 30, 90, 365].map(value => <option key={value} value={value}>{value === 1 ? "1 day (UTC)" : `Last ${value} days`}</option>)}</select></label>
        <div className="license-window-tabs" role="group" aria-label="Earnings perspective">
          <button type="button" aria-pressed={share === "uno"} onClick={() => chooseShare("uno")}>UNO</button>
          <button type="button" aria-pressed={share === "ulo"} disabled={!estimateAvailable} onClick={() => chooseShare("ulo")}>ULO estimate</button>
        </div>
        <Button variant="ghost" size="sm" disabled={selectedResource?.loading} onClick={retryHistory}>Refresh history</Button>
      </div>
      <p className="panel-note">{share === "ulo" && estimateAvailable
        ? `ULO estimate = owner incentives × ${distribution.uloPercentage}/${distribution.unoPercentage} by completion date (UTC), at the current ${distribution.unoPercentage}% UNO / ${distribution.uloPercentage}% ULO ${distribution.source === "active-lease" ? "active lease" : "license default"} split for every date. Past splits and actual operator credits may differ. Pending unlocks are UNO amounts.`
        : "UNO uses the provider's daily totals. The ULO estimate is built from owner incentives by completion date (UTC), so it can differ from those totals."}</p>
      {!estimateAvailable && <p className="panel-note" role="status">ULO estimate unavailable: it needs a recorded split with a nonzero UNO share.</p>}
      {share === "ulo" && ownerCurrent?.data?.daily.length === 0 && <p className="panel-note" role="status">No license-owner incentives returned for this period.</p>}
      {share === "ulo" && !estimateAvailable ? null
        : !selectedResource || (!selectedData && selectedResource.loading) ? <div><p role="status" className="flex items-center gap-2 py-4 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />{share === "ulo" ? "Loading owner incentives for the ULO estimate…" : "Loading license history…"}</p><ChartSkeleton height={220} /></div>
          : selectedResource.error && !selectedData ? <div role="alert" className="state-callout p-4 text-sm"><p>{share === "ulo" ? "Owner incentives could not be fully loaded. ULO estimate is unavailable." : selectedResource.error}</p><Button className="mt-3" variant="outline" size="sm" onClick={retryHistory}>Retry history</Button></div>
            : selectedData ? <div>
              {refreshing && <p role="status" className="mb-3 flex items-center gap-2 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Refreshing license history…</p>}
              {selectedResource.refreshError && <div role="alert" className="state-callout mb-3 p-3 text-sm"><span>{selectedResource.refreshError}</span><Button className="ml-3" variant="outline" size="sm" disabled={selectedResource.loading} onClick={retryHistory}>Retry history</Button></div>}
              <LicenseHistoryContent key={readIdentity} data={selectedData} share={share} distribution={distribution} pending={pending} foldDetails={foldDetails} />
            </div> : null}
    </div>}
  </section>;
}
