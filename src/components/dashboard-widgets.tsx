import { useState } from "react";
import type { DashboardSummary, StatisticsOverview, LicenseInventorySnapshot, LicenseHistoryData } from "../lib/bff-client";
import type { DashboardWidget } from "../lib/dashboard-schema.mjs";
import { widgetDefinition } from "../lib/dashboard-schema.mjs";
import { inventoryComplete, metricValue, observationLabel, scopedPerformance, scopeHref, type PerformanceRow } from "../lib/dashboard-metrics";
import type { FleetScanResource } from "../lib/fleet-scan-resource";
import type { Resource } from "../lib/resource-state";
import { formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { sourceLabel } from "../lib/source-labels";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { ChartSkeleton } from "./ui/chart";
import { MetricStrip } from "./metric-strip";
import { AttentionCenter } from "./attention-center";
import { Trend } from "./earnings-trend";
import { LicensePerformanceChart } from "./license-performance-chart";
import { EarningPerLicenseMetric } from "./earning-per-license-metric";
import type { EarningsRange } from "../lib/earnings-series";

export type DashboardData = {
  data: DashboardSummary; missing: string[]; demo?: boolean;
  statistics?: StatisticsOverview; statisticsMissing?: string[]; statisticsLoading?: boolean;
  statisticsError?: string | null; statisticsRefreshError?: string | null;
  dataUpdatedAt?: string | null; statisticsUpdatedAt?: string | null; onRetry?: () => Promise<void>;
  fleet?: FleetScanResource; inventory?: Resource<LicenseInventorySnapshot> | null;
};
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
function Freshness({ source, observedAt, children }: { source: string; observedAt?: string | null; children?: React.ReactNode }) {
  return <details className="dashboard-provenance"><summary>{source}</summary><p>Observed {observationLabel(observedAt)}</p>{children}</details>;
}
function Unavailable({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><p className="panel-note">{children}</p></CardContent></Card>;
}
export function NetworkHealth({ title, context }: { title: string; context: DashboardData }) {
  const { statistics, statisticsMissing = [], statisticsError, data, dataUpdatedAt, statisticsUpdatedAt, demo } = context;
  const rows = statistics && !statisticsMissing.includes("statistics.license-performance") ? statistics.licensePerformance : null;
  const values = (rows ?? []).map(row => row.uptime7d).filter((value): value is number => typeof value === "number" && value >= 0 && value <= 1);
  const flagged = rows === null || rows.some(row => typeof row.flagged !== "boolean") ? null : rows.filter(row => row.flagged).length;
  return <Card><CardHeader><CardTitle>{title}</CardTitle><p className="panel-note mt-1">Signals beyond the fleet summary, from the reads NodeHub has returned.</p></CardHeader><CardContent>
    <div className="network-list">
      <div className="network-row"><span>Flagged licenses</span>{flagged ? <a href="#/licenses?status=flagged">{count(flagged)}</a> : <strong>{count(flagged)}</strong>}</div>
      <div className="network-row"><span>Lowest 7D uptime</span><strong>{formatUptime(values.length ? values.reduce((a, v) => Math.min(a, v)) : null)}</strong></div>
      <div className="network-row"><span>Assets in transit</span>{data.bridge.transitAssetCount ? <a href="#/bridge">{count(data.bridge.transitAssetCount)}</a> : <strong>{count(data.bridge.transitAssetCount)}</strong>}</div>
    </div>
    <p className="panel-note mt-3">Performance signals cover returned rows, not a complete fleet analysis.</p>
    {statisticsMissing.length > 0 && <p className="panel-note mt-3">Some fleet signals are unavailable and stay blank instead of reading as zero.</p>}
    {statisticsError && !statistics && <p className="panel-note mt-3">Fleet performance could not be loaded. Open Nodes to retry the read.</p>}
    {context.statisticsRefreshError && <p role="status" className="panel-note mt-3">{context.statisticsRefreshError}</p>}
    {dataUpdatedAt && <p className="panel-note mt-3">Account summary read at {formatTimestampUtc(dataUpdatedAt)} UTC</p>}
    {statisticsUpdatedAt && <p className="panel-note mt-1">Fleet performance read at {formatTimestampUtc(statisticsUpdatedAt)} UTC</p>}
    {demo && <p className="panel-note mt-3">Synthetic demo data, not live provider values.</p>}
  </CardContent></Card>;
}
function RankWidget({ widget, context }: { widget: DashboardWidget; context: DashboardData }) {
  const scoped = scopedPerformance(widget, context.fleet?.data);
  if (!scoped.rows) return <Unavailable title={widget.title}>{scoped.reason}</Unavailable>;
  const field: keyof PerformanceRow = widget.rankMetric === "uptime7d" ? "uptime7d" : widget.rankMetric === "rewards24h" ? "ups24hMicros" : widget.rankMetric === "rewards30d" ? "ups30dMicros" : "ups7dMicros";
  const known = scoped.rows.filter(row => typeof row[field] === "number" && Number.isFinite(row[field]) && (field === "uptime7d" ? Number(row[field]) >= 0 && Number(row[field]) <= 1 : Number.isSafeInteger(row[field])));
  const sorted = [...known].sort((a, b) => ((Number(a[field]) - Number(b[field])) * (widget.direction === "asc" ? 1 : -1)) || (a.licenseId ?? "").localeCompare(b.licenseId ?? "")).slice(0, widget.limit);
  return <Card><CardHeader><CardTitle>{widget.title}</CardTitle><p className="panel-note">{known.length} of {scoped.rows.length} licenses with observations · {widget.rankMetric}</p></CardHeader><CardContent>
    {!sorted.length ? <p className="panel-note">No observations for this selection.</p> : <div className="dashboard-table-scroll" tabIndex={0} role="region" aria-label={widget.title}><table className="dashboard-ranking"><thead><tr><th>License</th><th>{field === "uptime7d" ? "7D uptime" : "Rewards (USD)"}</th></tr></thead><tbody>{sorted.map(row => <tr key={row.licenseId}><td><a href={scopeHref({ ...widget, scope: { kind: "license", id: row.licenseId } })}>{row.alias || row.licenseId}</a></td><td>{field === "uptime7d" ? formatUptime(row.uptime7d) : formatRewardsUsd(Number(row[field]))}</td></tr>)}</tbody></table></div>}
    <Freshness source="Complete fleet analysis" observedAt={context.fleet?.data?.fetchedAt} />
  </CardContent></Card>;
}
function EntityWidget({ widget, context }: { widget: DashboardWidget; context: DashboardData }) {
  const inventory = context.inventory?.data;
  if (!inventoryComplete(inventory)) return <Unavailable title={widget.title}>{context.inventory?.loading ? "Loading owned nodes and devices…" : "Verified inventory is unavailable. Refresh inventory to retry."}</Unavailable>;
  const rows = inventory!.licenses.filter(row => widget.scope.kind === "license" ? row.id === widget.scope.id : row.nodeId === widget.scope.id);
  if (!rows.length) return <Unavailable title={widget.title}>This selection is no longer available. Configure the widget to choose another.</Unavailable>;
  return <Card><CardHeader><CardTitle>{widget.title}</CardTitle><p className="panel-note">{widget.scope.kind === "node" ? "Node " : "License "}{widget.scope.id}</p></CardHeader><CardContent>
    <p className="panel-note">{rows.length} verified license association{rows.length === 1 ? "" : "s"}</p>
    <div className="dashboard-entity-list">{rows.map(row => <a className="dashboard-entity-row" key={row.id} href={scopeHref({ ...widget, scope: { kind: "license", id: row.id } })}><strong>{row.alias || row.id}</strong><span>{row.deviceName || "Device name not reported"}</span><span>{row.isOnline === true ? "Online" : row.isOnline === false ? "Offline" : "Online status unavailable"} · {row.isBound === true ? "Bound" : row.isBound === false ? "Unbound" : "Binding unavailable"}</span></a>)}</div>
    {context.inventory?.refreshError && <p role="status" className="panel-note">Inventory refresh failed. Showing the last snapshot.</p>}
    <Freshness source="Account inventory snapshot" observedAt={inventory?.indexedAt} />
  </CardContent></Card>;
}
function AverageEarningMetric({ widget, context, onRangeChange }: { widget: DashboardWidget; context: DashboardData; onRangeChange?: (range: string) => void }) {
  const [previewRange, setPreviewRange] = useState(widget.range ?? "1D");
  const range = onRangeChange ? widget.range ?? "1D" : previewRange;
  const value = metricValue({ ...widget, range }, context.data, context.missing, context.fleet?.data);
  const selectRange = (next: string) => {
    setPreviewRange(next);
    onRangeChange?.(next);
  };
  return <Card className="dashboard-metric"><div className="dashboard-metric-body">
    <div className="dashboard-average-header"><h2 className="stat-rail-label">{widget.title}</h2><div role="group" aria-label="Average earnings period" className="dashboard-average-periods chart-periods">
      {["1D", "7D", "30D"].map(option => <Button key={option} variant={range === option ? "outline" : "ghost"} size="sm" aria-pressed={range === option} onClick={() => selectRange(option)}>{option}</Button>)}
    </div></div>
    <p className="stat-rail-value">{value.value}</p><p className="panel-note">{value.detail}</p>
    <div className="dashboard-metric-footer"><Freshness source={value.source} observedAt={value.observedAt ?? context.dataUpdatedAt} />{value.href && <a className="dashboard-metric-link" href={value.href} aria-label={"View " + widget.title}>View →</a>}</div>
  </div></Card>;
}
export function DashboardWidgetView({ widget, context, history, onRangeChange }: { widget: DashboardWidget; context: DashboardData; history?: Resource<LicenseHistoryData>; onRangeChange?: (range: string) => void }) {
  const def = widgetDefinition(widget.type);
  if (!def) return <Unavailable title={widget.title}>This widget requires a newer version of NodeHub. Its saved configuration is preserved.</Unavailable>;
  if (widget.type === "attention") return <AttentionCenter summary={context.data} summaryMissing={context.missing} summaryMissingLabels={context.missing.map(sourceLabel)} statistics={context.statistics} statisticsMissing={context.statisticsMissing ?? []} statisticsMissingLabels={(context.statisticsMissing ?? []).map(sourceLabel)} statisticsLoading={context.statisticsLoading} statisticsError={context.statisticsError} statisticsRefreshError={context.statisticsRefreshError} demo={context.demo} onRetry={context.onRetry} />;
  if (widget.type === "network-health") return <NetworkHealth title={widget.title} context={context} />;
  if (widget.type === "fleet-summary") return <MetricStrip label={widget.title} items={[
    { label: "Fleet licenses", value: count(context.data.licenseSummary?.totalLicensesCount), details: ["Licenses on this account"] },
    { label: "24H rewards", value: metricValue({ ...widget, type: "today" }, context.data, context.missing).value, details: ["UTC day"] },
    { label: "7D rewards", value: metricValue({ ...widget, type: "seven-days" }, context.data, context.missing).value, details: ["Last 7 UTC days"] },
  ]} />;
  if (widget.type === "reward-history") return <Trend daily={context.data.daily} unavailable={context.missing.includes("rewards.daily-statistics")} overview onRangeChange={onRangeChange} widget={{ title: widget.title, range: widget.range as EarningsRange, display: widget.display as "bar" | "line" | "area" }} />;
  if (widget.type === "license-history") {
    if (!history?.data && !history?.error) return <Card className="chart-panel"><CardHeader><CardTitle>{widget.title}</CardTitle></CardHeader><CardContent><ChartSkeleton label="Loading license history…" height={220} /></CardContent></Card>;
    if (!history.data) return <Unavailable title={widget.title}>{history.error}</Unavailable>;
    return <div>{history.refreshError && <p role="status" className="panel-note">{history.refreshError}</p>}<LicensePerformanceChart data={history.data} widget={{ title: widget.title, display: widget.display as "bar" | "line" | "area" }} /><Freshness source="Owned license history" observedAt={history.data.fetchedAt} /></div>;
  }
  if (widget.type === "ranking") return <RankWidget widget={widget} context={context} />;
  if (widget.type === "entity") return <EntityWidget widget={widget} context={context} />;
  if (widget.type === "earning-per-license") return <EarningPerLicenseMetric daily={context.data.daily} window={widget.range} />;
  if (widget.type === "average-per-license") return <AverageEarningMetric widget={widget} context={context} onRangeChange={onRangeChange} />;
  const value = metricValue(widget, context.data, context.missing, context.fleet?.data);
  return <Card className="dashboard-metric"><div className="dashboard-metric-body">
    <h2 className="stat-rail-label">{widget.title}</h2><p className="stat-rail-value">{value.value}</p><p className="panel-note">{value.detail}</p>
    <div className="dashboard-metric-footer"><Freshness source={value.source} observedAt={value.observedAt ?? context.dataUpdatedAt} />{value.href && <a className="dashboard-metric-link" href={value.href} aria-label={"View " + widget.title}>View →</a>}</div>
  </div></Card>;
}
