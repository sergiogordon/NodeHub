import { useMemo, useState } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import type { DashboardSummary } from "../lib/bff-client";
import { createLicenseRouteRef } from "../lib/navigation";
import { operatorContextHref } from "../lib/operator-context";
import { formatRewardsUsd as formatRewards, formatTimestampUtc, parseMicros, utcDay } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { InsightFinding } from "../lib/insights-findings";
import type { InsightThresholds, RewardPeriodComparison, ScanInsights, ScanRow } from "../lib/insights-periods";
import { DashboardDialog } from "./dashboard-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type DailyReward = DashboardSummary["daily"][number];

type LicenseEvidence = {
  licenseId: string;
  label: string;
  rewardsMicros: bigint | null;
  uptime: number | null;
};

function normalizeLicense(row: ScanRow): LicenseEvidence | null {
  const licenseId = typeof row.licenseId === "string" ? row.licenseId.trim() : "";
  if (!licenseId) return null;
  const rewardsMicros = typeof row.ups7dMicros === "number" && Number.isSafeInteger(row.ups7dMicros) ? BigInt(row.ups7dMicros) : null;
  const uptime = typeof row.uptime7d === "number" && Number.isFinite(row.uptime7d) && row.uptime7d >= 0 && row.uptime7d <= 1 ? row.uptime7d : null;
  return { licenseId, label: typeof row.alias === "string" && row.alias.trim() ? row.alias.trim() : licenseId, rewardsMicros, uptime };
}

function periodBounds(comparison: RewardPeriodComparison, endsAt: string) {
  const anchor = utcDay(endsAt);
  if (anchor === null) return null;
  const dayMs = 86400000;
  const currentEnd = anchor;
  const currentStart = anchor - (comparison.days - 1) * dayMs;
  const priorEnd = anchor - comparison.days * dayMs;
  const priorStart = priorEnd - (comparison.days - 1) * dayMs;
  const toIso = (day: number) => new Date(day).toISOString().slice(0, 10);
  return {
    current: { start: comparison.current?.startDate ?? toIso(currentStart), end: comparison.current?.endDate ?? toIso(currentEnd) },
    prior: { start: comparison.prior?.startDate ?? toIso(priorStart), end: comparison.prior?.endDate ?? toIso(priorEnd) },
  };
}

function dailyRowsForWindow(start: string, end: string, daily: DailyReward[]) {
  const startDay = utcDay(start);
  const endDay = utcDay(end);
  if (startDay === null || endDay === null || endDay < startDay) return [];
  const byDate = new Map<string, DailyReward[]>();
  for (const row of daily) {
    const day = utcDay(row.date);
    if (day === null) continue;
    const key = new Date(day).toISOString().slice(0, 10);
    byDate.set(key, [...(byDate.get(key) ?? []), row]);
  }
  const result: Array<{ date: string; value: string; allocations: string }> = [];
  for (let day = startDay; day <= endDay; day += 86400000) {
    const date = new Date(day).toISOString().slice(0, 10);
    const records = byDate.get(date) ?? [];
    let value: string;
    if (!records.length) value = "No record returned";
    else if (records.length > 1) value = "Repeated date · comparison withheld";
    else {
      const micros = parseMicros(records[0].amountMicros);
      value = micros === null ? "Amount unavailable" : formatRewards(micros);
    }
    const allocationCounts = records.map(record => record.allocationCount).filter((count): count is number => typeof count === "number" && Number.isSafeInteger(count));
    const allocations = records.length > 1
      ? "Multiple records"
      : allocationCounts.length ? allocationCounts[0].toLocaleString() : "—";
    result.push({ date, value, allocations });
  }
  return result;
}

function DailyEvidenceWindow({ label, start, end, total, daily }: { label: string; start: string; end: string; total: string; daily: DailyReward[] }) {
  const rows = dailyRowsForWindow(start, end, daily);
  return <div className="insight-support-window">
    <div className="insight-support-window-heading"><h4>{label}</h4><span>{start} – {end} UTC</span></div>
    <p className="insight-support-window-total">Window total <strong>{total}</strong></p>
    <div className="insight-support-table-scroll" tabIndex={0} role="region" aria-label={`${label} daily reward records`}>
      <table className="insight-support-table">
        <caption className="sr-only">{label} daily reward records from {start} through {end} UTC</caption>
        <thead><tr><th scope="col">UTC day</th><th scope="col">Rewards</th><th scope="col">Allocations</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.date}><th scope="row">{row.date}</th><td>{row.value}</td><td>{row.allocations}</td></tr>)}</tbody>
      </table>
    </div>
  </div>;
}

function RewardPeriodEvidence({ finding, comparison, daily, endsAt }: { finding: InsightFinding; comparison: RewardPeriodComparison | null; daily: DailyReward[]; endsAt: string }) {
  if (!comparison) return <p className="insight-support-empty">The comparison details are no longer available in this view. Refresh Insights to load the current returned reward records.</p>;
  const bounds = periodBounds(comparison, endsAt);
  if (!bounds) return <p className="insight-support-empty">A valid UTC day is not available to lay out the reward windows.</p>;
  const currentTotal = comparison.currentMicros === null ? "Unavailable" : formatRewards(comparison.currentMicros);
  const priorTotal = comparison.priorMicros === null ? "Unavailable" : formatRewards(comparison.priorMicros);
  const delta = comparison.deltaMicros === null ? "Unavailable" : formatRewards(comparison.deltaMicros);
  const change = comparison.deltaPercent === null
    ? comparison.availability === "prior-empty" ? "Undefined · prior total is $0.00" : "Unavailable"
    : `${comparison.deltaPercent >= 0 ? "Up" : "Down"} ${Math.abs(comparison.deltaPercent * 100).toFixed(1)}%`;
  const availability = comparison.availability === "available"
    ? "Both windows have one valid returned UTC-day reward record for every day."
    : comparison.availability === "current-incomplete"
      ? "The current window is incomplete: one or more days are missing, repeated, or have an unavailable amount."
      : comparison.availability === "prior-incomplete"
        ? "The prior window is incomplete: one or more days are missing, repeated, or have an unavailable amount."
        : comparison.availability === "prior-empty"
          ? "The prior window total is zero, so a percentage change is undefined."
          : "A valid UTC-day anchor was not available for this comparison.";
  return <>
    <div className="insight-support-metrics" aria-label="Reward comparison summary">
      <div><span>Current window</span><strong>{currentTotal}</strong><small>{bounds.current.start} – {bounds.current.end} UTC</small></div>
      <div><span>Prior window</span><strong>{priorTotal}</strong><small>{bounds.prior.start} – {bounds.prior.end} UTC</small></div>
      <div><span>Difference · {change}</span><strong>{delta}</strong><small>{availability}</small></div>
    </div>
    <p className="insight-support-note">{finding.evidence}. Each row below is the returned daily record used to build the window total. Missing or repeated dates remain visible and are not treated as zero.</p>
    <div className="insight-support-periods">
      <DailyEvidenceWindow label="Current window" start={bounds.current.start} end={bounds.current.end} total={currentTotal} daily={daily} />
      <DailyEvidenceWindow label="Prior window" start={bounds.prior.start} end={bounds.prior.end} total={priorTotal} daily={daily} />
    </div>
  </>;
}

function LicenseEvidenceList({ rows, identity, uptimeFinding }: { rows: LicenseEvidence[]; identity: string; uptimeFinding: boolean }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? rows.filter(row => row.label.toLocaleLowerCase().includes(needle) || row.licenseId.toLocaleLowerCase().includes(needle)) : rows;
  }, [query, rows]);
  const visible = filtered.slice(0, limit);
  return <section className="insight-support-license-section" aria-labelledby="insight-support-license-title">
    <div className="insight-support-list-heading"><h4 id="insight-support-license-title">Matching licenses</h4><span role="status" aria-live="polite" aria-atomic="true">{filtered.length.toLocaleString()} match · showing {visible.length.toLocaleString()}</span></div>
    <label className="insight-support-search"><span className="sr-only">Search matching licenses</span><Search size={15} aria-hidden="true" /><Input type="search" placeholder="Search alias or license ID" value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} /></label>
    <div className="insight-support-license-list">
      {visible.map(row => <a key={row.licenseId} className="insight-support-license" href={operatorContextHref("#/nodes", { licenseId: createLicenseRouteRef(identity, row.licenseId) })}>
        <span className="insight-support-license-name"><strong>{row.label}</strong><small>{row.licenseId}</small></span>
        <span className="insight-support-license-value"><strong>{uptimeFinding ? (row.uptime === null ? "—" : formatUptime(row.uptime)) : formatRewards(row.rewardsMicros)}</strong><small>{uptimeFinding ? "7D uptime" : "7D rewards"}</small></span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>)}
      {!visible.length && <p className="insight-support-empty">No matching license IDs or aliases.</p>}
    </div>
    {visible.length < filtered.length && <Button className="insight-support-more" variant="outline" size="sm" onClick={() => setLimit(current => current + 30)}>Show next {Math.min(30, filtered.length - visible.length).toLocaleString()} licenses</Button>}
  </section>;
}

function LicenseFindingEvidence({ finding, performanceRows, thresholds, identity }: { finding: InsightFinding; performanceRows: ScanRow[] | null; thresholds: InsightThresholds; identity: string }) {
  const uptimeFinding = finding.kind === "scan-low-uptime";
  const rows = useMemo(() => (performanceRows ?? []).flatMap(raw => {
    const row = normalizeLicense(raw);
    if (!row) return [];
    if (uptimeFinding) return row.uptime !== null && row.uptime < thresholds.lowUptime ? [row] : [];
    return row.rewardsMicros === 0n ? [row] : [];
  }).sort((a, b) => uptimeFinding
    ? (a.uptime ?? 0) - (b.uptime ?? 0) || a.label.localeCompare(b.label)
    : a.label.localeCompare(b.label)), [performanceRows, thresholds.lowUptime, uptimeFinding]);
  return <>
    <div className="insight-support-filter"><span>Filter applied</span><strong>{uptimeFinding ? "Reported 7D uptime < " + (thresholds.lowUptime * 100).toFixed(0) + "%" : "Reported 7D rewards = $0.00"}</strong><small>Only complete-scan rows with a returned, valid value are included.</small></div>
    {performanceRows === null
      ? <p className="insight-support-empty">The matching scan rows are not available in this session. Refresh the complete fleet scan to inspect individual licenses.</p>
      : <LicenseEvidenceList rows={rows} identity={identity} uptimeFinding={uptimeFinding} />}
  </>;
}

function ConcentrationEvidence({ scan, identity }: { scan: ScanInsights | null; identity: string }) {
  const concentration = scan?.concentration;
  const top = scan?.rankings?.topRewards ?? [];
  if (!concentration || concentration.totalRewardsMicros === null || concentration.topRewardsMicros === null) {
    return <p className="insight-support-empty">The complete scan no longer has enough returned reward values to calculate the top-license share. Refresh the scan before relying on this conclusion.</p>;
  }
  return <>
    <div className="insight-support-metrics" aria-label="Reward concentration summary">
      <div><span>Top {concentration.topCount} licenses</span><strong>{formatRewards(concentration.topRewardsMicros)}</strong><small>Returned 7D rewards</small></div>
      <div><span>Complete scan total</span><strong>{formatRewards(concentration.totalRewardsMicros)}</strong><small>{concentration.knownRewardRows.toLocaleString()} licenses with known 7D rewards</small></div>
      <div><span>Share held by top group</span><strong>{concentration.topShareRatio === null ? "—" : (concentration.topShareRatio * 100).toFixed(1) + "%"}</strong><small>Top group divided by complete-scan total</small></div>
    </div>
    <section className="insight-support-license-section" aria-labelledby="insight-support-top-title">
      <div className="insight-support-list-heading"><h4 id="insight-support-top-title">Top contributors</h4><span>Sorted by returned 7D rewards</span></div>
      <div className="insight-support-license-list">{top.map(row => <a key={row.licenseId} className="insight-support-license" href={operatorContextHref("#/nodes", { licenseId: createLicenseRouteRef(identity, row.licenseId) })}>
        <span className="insight-support-license-name"><strong>{row.label}</strong><small>{row.licenseId}{row.uptime === null ? "" : " · " + formatUptime(row.uptime) + " 7D uptime"}</small></span>
        <span className="insight-support-license-value"><strong>{formatRewards(row.rewardsMicros)}</strong><small>7D rewards</small></span><ArrowUpRight size={14} aria-hidden="true" />
      </a>)}</div>
    </section>
  </>;
}

function CoverageEvidence({ finding, scan, performanceRows }: { finding: InsightFinding; scan: ScanInsights | null; performanceRows: ScanRow[] | null }) {
  const total = scan?.totalLicenses;
  const observed = performanceRows?.length ?? 0;
  return <>
    <div className="insight-support-filter"><span>Why the fleet conclusion is withheld</span><strong>A complete ownership-checked scan is required</strong><small>{finding.detail}</small></div>
    <dl className="insight-support-source-details">
      <div><dt>Current performance rows</dt><dd>{performanceRows === null ? "Unavailable" : observed.toLocaleString() + " returned rows"}</dd></div>
      <div><dt>Reported fleet size</dt><dd>{total === null || total === undefined ? "Not returned" : total.toLocaleString() + " licenses"}</dd></div>
      <div><dt>Source field</dt><dd>{finding.evidence}</dd></div>
      <div><dt>Observed at</dt><dd>{scan?.observedAt ? formatTimestampUtc(scan.observedAt) + " UTC" : "Unavailable"}</dd></div>
    </dl>
    <a className="section-link insight-support-action" href={operatorContextHref("#/nodes")}>Open Nodes to run a complete scan <ArrowUpRight size={14} aria-hidden="true" /></a>
  </>;
}

export function InsightSupportDialog({ finding, comparisons, daily, endsAt, scan, performanceRows, thresholds, identity, onClose }: {
  finding: InsightFinding;
  comparisons: RewardPeriodComparison[];
  daily: DailyReward[];
  endsAt: string;
  scan: ScanInsights | null;
  performanceRows: ScanRow[] | null;
  thresholds: InsightThresholds;
  identity: string;
  onClose: () => void;
}) {
  const comparison = finding.kind === "account-period-change" || finding.kind === "account-period-unavailable"
    ? comparisons.find(entry => entry.key === finding.title.slice(0, finding.title.indexOf(" "))) ?? comparisons.find(entry => entry.availability !== "available") ?? null
    : null;
  return <DashboardDialog title="Supporting evidence" onClose={onClose} wide>
    <div className="insight-support-content">
      <section aria-labelledby="insight-support-conclusion-title">
        <p className="insight-support-kicker">{finding.scope === "scan" ? "Complete scan evidence" : "Returned reward evidence"}</p>
        <h3 id="insight-support-conclusion-title" className="insight-support-conclusion">{finding.title}</h3>
        <p className="insight-support-detail">{finding.detail}</p>
      </section>
      <dl className="insight-support-source-details">
        <div><dt>Source</dt><dd>{finding.evidence}</dd></div>
        <div><dt>Observed at</dt><dd>{finding.observedAt ? formatTimestampUtc(finding.observedAt) + " UTC" : "Unavailable"}</dd></div>
      </dl>
      {finding.kind === "account-period-change" || finding.kind === "account-period-unavailable"
        ? <RewardPeriodEvidence finding={finding} comparison={comparison} daily={daily} endsAt={endsAt} />
        : finding.kind === "scan-zero-reward" || finding.kind === "scan-low-uptime"
          ? <LicenseFindingEvidence finding={finding} performanceRows={performanceRows} thresholds={thresholds} identity={identity} />
          : finding.kind === "scan-concentration"
            ? <ConcentrationEvidence scan={scan} identity={identity} />
            : <CoverageEvidence finding={finding} scan={scan} performanceRows={performanceRows} />}
    </div>
  </DashboardDialog>;
}
