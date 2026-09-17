import type { ReactNode } from "react";
import { ArrowRight, Gauge, Network, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { MetricStrip } from "./metric-strip";
import { formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { RewardValuationNote } from "./reward-valuation-note";
import type { DashboardSummary, StatisticsOverview } from "../lib/bff-client";
import { AttentionCenter } from "./attention-center";
import { operatorContextHref } from "../lib/operator-context";
import { sourceLabel } from "../lib/source-labels";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

export function SectionLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return <a href={operatorContextHref(href)} className={"section-link " + className}>{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

// One network-health line: a label, a value the returned reads support, and a
// destination. A row without a destination stays a plain value, so a read that
// returned nothing never looks like an invitation to act.
function HealthRow({ href, icon, label, value }: { href?: string; icon: ReactNode; label: string; value: string }) {
  const body = <><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon">{icon}</span><span className="network-row-label">{label}</span></span><span className="network-row-value">{value}</span></>;
  return href ? <a className="network-row" href={operatorContextHref(href)}>{body}</a> : <div className="network-row">{body}</div>;
}

export function Overview({ data, missing, demo = false, statistics, statisticsMissing = [], statisticsLoading = false, statisticsError = null, statisticsRefreshError = null, dataUpdatedAt, statisticsUpdatedAt, onRetry }: { data: DashboardSummary; missing: string[]; demo?: boolean; statistics?: StatisticsOverview; statisticsMissing?: string[]; statisticsLoading?: boolean; statisticsError?: string | null; statisticsRefreshError?: string | null; dataUpdatedAt?: string | null; statisticsUpdatedAt?: string | null; onRetry?: () => Promise<void> }) {
  const licenses = data.licenseSummary;
  const windows = data.rewardWindows;
  const transit = data.bridge.transitAssetCount;
  // The performance read is one page of returned fleet detail. A source the read
  // reports as missing stays unavailable instead of becoming a fabricated zero.
  const performanceMissing = statisticsMissing.includes("statistics.license-performance");
  const performance = statistics && !performanceMissing ? statistics.licensePerformance : null;
  const flagged = performance === null ? null : performance.filter(row => row.flagged === true).length;
  const uptimes = performance === null ? [] : performance.map(row => row.uptime7d).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const lowestUptime = uptimes.length > 0 ? Math.min(...uptimes) : null;
  const updated = dataUpdatedAt && Number.isFinite(Date.parse(dataUpdatedAt)) ? formatTimestampUtc(dataUpdatedAt) : null;
  const fleetUpdated = statisticsUpdatedAt && Number.isFinite(Date.parse(statisticsUpdatedAt)) ? formatTimestampUtc(statisticsUpdatedAt) : null;
  return <div className="overview-stack">
    <MetricStrip label="Fleet summary" items={[
      { label: "Fleet licenses", value: count(licenses?.totalLicensesCount), details: ["Licenses on this account"] },
      { label: "Active licenses", value: count(licenses?.activeLicensesCount), details: ["Bound " + count(licenses?.boundLicensesCount)] },
      { label: "24H rewards", value: formatRewards(windows?.todayMicros), details: ["UTC day"] },
      { label: "7D rewards", value: formatRewards(windows?.last7DaysMicros), details: ["Last 7 UTC days"] },
    ]} />
    <AttentionCenter summary={data} summaryMissing={missing} summaryMissingLabels={missing.map(sourceLabel)} statistics={statistics} statisticsMissing={statisticsMissing} statisticsMissingLabels={statisticsMissing.map(sourceLabel)} statisticsLoading={statisticsLoading} statisticsError={statisticsError} statisticsRefreshError={statisticsRefreshError} onRetry={onRetry} />
    <div className="overview-grid">
      <Trend daily={data.daily} unavailable={missing.includes("rewards.daily-statistics")} overview />
      <Card>
        <CardHeader><CardTitle>Network health</CardTitle><p className="panel-note mt-1">Signals beyond the fleet summary, from the reads NodeHub has returned.</p></CardHeader>
        <CardContent>
          <div className="network-list">
            <HealthRow href={flagged !== null && flagged > 0 ? "#/licenses?status=flagged" : undefined} icon={<ShieldAlert size={15} aria-hidden="true" />} label="Flagged licenses" value={count(flagged)} />
            <HealthRow icon={<Gauge size={15} aria-hidden="true" />} label="Lowest 7D uptime" value={formatUptime(lowestUptime)} />
            <HealthRow href={transit != null && transit > 0 ? "#/bridge" : undefined} icon={<Network size={15} aria-hidden="true" />} label="Assets in transit" value={count(transit)} />
          </div>
          {statisticsMissing.length > 0 && <p className="panel-note mt-3">Some fleet signals are unavailable and stay blank instead of reading as zero.</p>}
          {statisticsError && !statistics && <p className="panel-note mt-3">Fleet performance could not be loaded. Open Nodes to retry the read.</p>}
          {updated && <p className="panel-note mt-3">Account summary read at {updated} UTC</p>}
          {/* The fleet health rows come from their own read, so they carry their
              own freshness instead of borrowing the summary's timestamp. */}
          {fleetUpdated && <p className="panel-note mt-1">Fleet performance read at {fleetUpdated} UTC</p>}
          {demo && <p className="panel-note mt-3">Synthetic demo data, not live provider values.</p>}
        </CardContent>
      </Card>
    </div>
    <div className="flex flex-wrap items-center gap-x-6"><SectionLink href="#/rewards">Review rewards</SectionLink><SectionLink href="#/nodes">View fleet performance</SectionLink></div>
    <RewardValuationNote />
  </div>;
}
