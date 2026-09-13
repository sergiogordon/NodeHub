import { useEffect, useState } from "react";
import { getEarningLicenseCounts, type EarningLicenseCounts } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";

export function EarningLicenses({ identity, revision, onUnauthorized }: HistoryContext) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<Resource<EarningLicenseCounts> | null>(null);
  const key = [identity, revision, request].join(":");
  useEffect(() => {
    if (!request) return;
    return startResourceRead(key, signal => getEarningLicenseCounts(undefined, signal), setResult, onUnauthorized);
  }, [key, request, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  const data = current?.data;
  return <Card className="mt-5"><CardHeader><CardTitle>Earning licenses</CardTitle><p className="text-sm text-slate-600">Unique licenses with positive net rewards in each upstream reporting window.</p></CardHeader><CardContent>
    <div className="grid gap-4 sm:grid-cols-3">{[["Past 24 hours", data?.last24h], ["Past 7 days", data?.last7Days], ["Past 30 days", data?.last30Days]].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 p-4"><p className="text-xs text-slate-500">{label}</p><p className="mt-2 text-2xl font-semibold">{typeof value === "number" ? value.toLocaleString() : "—"}</p></div>)}</div>
    <div className="mt-4 flex flex-wrap items-center gap-3"><Button variant="outline" size="sm" disabled={current?.loading} onClick={() => setRequest(n => n + 1)}>{current?.loading ? "Scanning all licenses…" : data ? "Refresh earning counts" : "Calculate earning counts"}</Button><p role="status" className="text-xs text-slate-600">{current?.loading ? "Checking every performance page. Large fleets can take up to two minutes." : data ? `All ${data.totalLicenses.toLocaleString()} licenses checked · ${new Date(data.fetchedAt).toLocaleString()} · cached up to two minutes` : "Counts appear only when complete account coverage is verified."}</p></div>
    {current?.error && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{current.error} Incomplete results are never presented as fleet totals.</p>}
    <p className="mt-3 text-xs text-slate-500">A license is counted once per window, even if it has multiple allocations. These windows are not a historical daily license-count series.</p>
  </CardContent></Card>;
}
