import { useEffect, useState } from "react";
import { getEarningLicenseCounts, type EarningLicenseCounts } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";
import { EarningLicenseChart } from "./earning-license-chart";
import type { DailyRewardRecord, RewardWindowSummary } from "../lib/earning-license-series";
import { formatTimestampUtc } from "../lib/reward-format";

export function EarningLicenses({ identity, revision, onUnauthorized, daily, rewardWindows, dailyUnavailable = false, onCountsChange, initialCounts = null, demo = false }: HistoryContext & { daily: DailyRewardRecord[] | null; rewardWindows?: RewardWindowSummary | null; dailyUnavailable?: boolean; onCountsChange?: (counts: EarningLicenseCounts | null) => void; initialCounts?: EarningLicenseCounts | null; demo?: boolean }) {
  const [request, setRequest] = useState(demo ? 1 : 0);
  const [result, setResult] = useState<Resource<EarningLicenseCounts> | null>(null);
  const key = [identity, revision, request].join(":");
  useEffect(() => {
    if (!request) return;
    return startResourceRead(key, signal => getEarningLicenseCounts(undefined, signal), setResult, onUnauthorized);
  }, [key, request, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  // A partial or failed refresh must not fall back to prior/initial counts as if the scan succeeded.
  const data = current ? (current.error || current.loading || current.partial ? null : current.data) : initialCounts;
  useEffect(() => { onCountsChange?.(data ?? null); }, [data, onCountsChange]);
  return <><Card className="analytics-panel mt-5"><CardHeader><CardTitle>Earning licenses</CardTitle><p className="panel-note">Unique licenses with positive net rewards in each upstream reporting window.</p></CardHeader><CardContent>
    <div className="grid gap-4 sm:grid-cols-3">{[["Past 24 hours", data?.last24h], ["Past 7 days", data?.last7Days], ["Past 30 days", data?.last30Days]].map(([label, value]) => <div key={label} className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">{label}</p><p className="metric-value mt-2">{typeof value === "number" ? value.toLocaleString() : "—"}</p></div>)}</div>
    <div className="mt-4 flex flex-wrap items-center gap-3"><Button variant="outline" size="sm" disabled={current?.loading} onClick={() => setRequest(n => n + 1)}>{current?.loading ? "Scanning all licenses…" : data ? "Refresh earning counts" : "Calculate earning counts"}</Button><p role="status" className="panel-note">{current?.loading ? "Checking every performance page. Large fleets can take up to two minutes." : data ? `All ${data.totalLicenses.toLocaleString()} licenses checked · ${formatTimestampUtc(data.fetchedAt)} UTC · cached up to two minutes` : "Counts appear only when complete account coverage is verified."}</p></div>
    {current?.error && <p role="alert" className="state-callout mt-3 p-3 text-sm">{current.error} Incomplete results are never presented as fleet totals.</p>}
    {current?.partial && <p role="alert" className="state-callout mt-3 p-3 text-sm">The scan returned only partial coverage. Earning-license totals stay hidden until every owned page is available.</p>}
    <p className="panel-note mt-3">A license is counted once per window, even if it has multiple allocations. These windows are not a historical daily license-count series.</p>
  </CardContent></Card><EarningLicenseChart daily={daily} rewardWindows={rewardWindows} counts={data} dailyUnavailable={dailyUnavailable} /></>;
}
