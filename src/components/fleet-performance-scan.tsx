import { LoaderCircle, Radar } from "lucide-react";
import type { FleetPerformanceScan as FleetPerformanceScanData } from "../lib/bff-client";
import { useFleetPerformanceScan, type FleetScanResource } from "../lib/fleet-scan-resource";
import { formatTimestampUtc } from "../lib/reward-format";
import type { HistoryContext } from "./license-history";
import { Button } from "./ui/button";

/**
 * Licenses starts the full-fleet request with the catalog, and keeps the last
 * result on screen while a refresh runs. Nodes keeps an explicit operator action;
 * Insights and Trends receive the shared resource as read-only evidence.
 */
export function FleetScanControl({ analysis, compact = false, disabled = false, autoStart = false, purpose = "fleet-analysis" }: { analysis: FleetScanResource; compact?: boolean; disabled?: boolean; autoStart?: boolean; purpose?: "fleet-analysis" | "node-rewards" }) {
  const { resource, data, requested, refresh, cancel } = analysis;
  const nodeRewards = purpose === "node-rewards";
  const loading = resource?.loading === true;
  const error = resource?.error ?? null;
  const refreshError = resource?.refreshError ?? null;
  const partial = resource?.partial === true;
  return <div className={`fleet-scan-control${compact ? " fleet-scan-control-compact" : ""}`} role="group" aria-label={nodeRewards ? "Node reward scan control" : "Full fleet scan control"}>
    <div className="fleet-scan-control-copy"><span className="fleet-scan-control-icon" aria-hidden="true"><Radar size={15} /></span><span><strong>{data ? `${nodeRewards ? "Node rewards" : "Full fleet"} · received ${formatTimestampUtc(data.fetchedAt)} UTC` : nodeRewards ? "Node reward totals" : autoStart ? "Full fleet rewards" : "Full fleet analysis"}</strong><small>{data ? "Complete ownership-checked scan" : nodeRewards ? "Calculate 7D rewards for each node" : autoStart ? "Complete 24H, 7D, and 30D per-license report" : "Optional complete performance scan"}</small></span></div>
    <div className="fleet-scan-control-actions"><Button variant="outline" size="sm" disabled={disabled || loading} onClick={refresh}>{loading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Radar size={14} aria-hidden="true" />}{loading ? (nodeRewards ? "Calculating node rewards…" : "Scanning full fleet…") : data ? (nodeRewards ? "Refresh node totals" : "Refresh full fleet") : error ? "Retry full fleet scan" : nodeRewards ? "Calculate node totals" : autoStart ? "Load full fleet rewards" : "Analyze full fleet"}</Button>{loading && <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>}</div>
    {disabled && !data && <p className="fleet-scan-control-note">Full-fleet analysis is unavailable in the local demo session.</p>}
    {!autoStart && !disabled && !requested && !data && !error && <p className="fleet-scan-control-note">{nodeRewards ? "A complete scan is required to total rewards by node." : "Run only when whole-fleet counts, rankings, or exception review are needed."}</p>}
    {autoStart && !requested && !data && !error && <p className="fleet-scan-control-note">The read-only scan runs alongside the catalog. The last result stays visible while it refreshes.</p>}
    {loading && <p role="status" className="fleet-scan-control-status">Checking every owned performance page.{nodeRewards ? " Node totals will appear after complete coverage is confirmed." : " Current rows remain usable while the scan runs."}{data ? " The prior complete result remains visible while this refresh runs." : ""}</p>}
    {refreshError && <p role="alert" className="fleet-scan-control-status">{refreshError}</p>}
    {error && !data && <p role="alert" className="fleet-scan-control-status">{error} {nodeRewards ? "No node totals are shown until a complete scan succeeds." : "The current returned page remains the fallback."}</p>}
    {partial && <p role="alert" className="fleet-scan-control-status">The latest scan did not prove complete coverage. {data ? "The prior complete result remains visible." : "Whole-fleet results stay hidden."}</p>}
  </div>;
}

/** Backwards-compatible export for the render harness and any external callers. */
export function FleetPerformanceScan({ identity, revision, onUnauthorized, analysis, compact = false }: HistoryContext & { analysis?: FleetScanResource; compact?: boolean; onData?: (data: FleetPerformanceScanData | null) => void }) {
  const local = useFleetPerformanceScan(identity, revision, onUnauthorized);
  return <FleetScanControl analysis={analysis ?? local} compact={compact} />;
}
