import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { RankedList } from "./ranked-list";
import type { StatisticsOverview } from "../lib/bff-client";
import { formatRewardsUsd as formatRewards, parseMicros } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";

const shortId = (value: string) => value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;

export function PerformanceHighlights({ performance, complete = false, totalLicenses }: { performance: StatisticsOverview["licensePerformance"]; complete?: boolean; totalLicenses?: number }) {
  const returned = performance.filter(row => typeof row.licenseId === "string" && parseMicros(row.ups7dMicros) !== null);
  const topRewards = returned.slice().sort((a, b) => {
    const delta = (parseMicros(b.ups7dMicros) ?? 0n) - (parseMicros(a.ups7dMicros) ?? 0n);
    return delta > 0n ? 1 : delta < 0n ? -1 : (a.alias ?? "").localeCompare(b.alias ?? "");
  }).slice(0, 5);
  const lowestUptime = returned.filter(row => typeof row.uptime7d === "number" && Number.isFinite(row.uptime7d)).slice().sort((a, b) => a.uptime7d! - b.uptime7d! || b.ups7dMicros - a.ups7dMicros).slice(0, 5);
  const name = (row: StatisticsOverview["licensePerformance"][number]) => row.alias || shortId(row.licenseId!);
  const coverage = complete ? `Complete scan · ${totalLicenses?.toLocaleString() ?? returned.length.toLocaleString()} licenses` : "Current returned performance page only";
  return <Card className="table-panel">
    <CardHeader><CardTitle>{complete ? "Whole-fleet performance highlights" : "Fleet performance highlights"}</CardTitle><p className="panel-note">{complete ? "Comparisons derived from a complete, ownership-checked performance scan." : "Quick comparisons derived from the currently returned performance page. They are not a whole-fleet ranking until every page has loaded."}</p></CardHeader>
    <CardContent>{!returned.length ? <p className="py-8 text-sm text-[var(--text-muted)]">No complete license performance rows are available for comparison.</p> : <div className="performance-highlights-grid grid items-start gap-8 xl:grid-cols-2">
      <div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Top 7D rewards</h3><RankedList label="Top 7D rewards" items={topRewards.map(row => ({ key: row.licenseId!, title: <span className="block max-w-52 truncate" title={row.licenseId}>{name(row)}</span>, detail: formatUptime(row.uptime7d), value: formatRewards(String(row.ups7dMicros)) }))} empty="No complete reward rows returned." /></div>
      <div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Lowest reported uptime</h3><RankedList label="Lowest reported uptime" items={lowestUptime.map(row => ({ key: row.licenseId!, title: <span className="block max-w-52 truncate" title={row.licenseId}>{name(row)}</span>, detail: formatRewards(String(row.ups7dMicros)), value: <span className={typeof row.uptime7d === "number" && row.uptime7d < 0.6 ? "text-[var(--danger)]" : undefined}>{formatUptime(row.uptime7d)}</span> }))} empty="No uptime values returned." />{lowestUptime.length > 0 && lowestUptime.length < 5 && <p className="ranked-column-note">Only {lowestUptime.length.toLocaleString()} returned {lowestUptime.length === 1 ? "license has" : "licenses have"} a usable uptime value.</p>}</div>
    </div>}<p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">{coverage}. Missing or invalid values remain excluded rather than treated as zero.</p></CardContent>
  </Card>;
}
