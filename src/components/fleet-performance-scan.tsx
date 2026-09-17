import { LoaderCircle, Radar } from "lucide-react";
import type { FleetPerformanceScan as FleetPerformanceScanData } from "../lib/bff-client";
import { useFleetPerformanceScan, type FleetScanResource } from "../lib/fleet-scan-resource";
import { formatTimestampUtc } from "../lib/reward-format";
import type { HistoryContext } from "./license-history";
import { Button } from "./ui/button";

/**
 * The full-fleet request is an operator action, not a page-load dependency.
 * Licenses and Nodes own the control; Insights and Trends receive the shared
 * resource as read-only evidence and never start another scan.
 */
export function FleetScanControl({ analysis, compact = false, disabled = false }: { analysis: FleetScanResource; compact?: boolean; disabled?: boolean }) {
  const { resource, data, requested, refresh, cancel } = analysis;
  const loading = resource?.loading === true;
  const error = resource?.error ?? null;
  const refreshError = resource?.refreshError ?? null;
  const partial = resource?.partial === true;
  return <div className={`fleet-scan-control${compact ? " fleet-scan-control-compact" : ""}`} role="group" aria-label="Full fleet scan control">
    <div className="fleet-scan-control-copy"><span className="fleet-scan-control-icon" aria-hidden="true"><Radar size={15} /></span><span><strong>{data ? `Full fleet · received ${formatTimestampUtc(data.fetchedAt)} UTC` : "Full fleet analysis"}</strong><small>{data ? "Ownership-checked result" : "Optional complete performance scan"}</small></span></div>
    <div className="fleet-scan-control-actions"><Button variant="outline" size="sm" disabled={disabled || loading} onClick={refresh}>{loading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Radar size={14} aria-hidden="true" />}{loading ? "Scanning full fleet…" : data ? "Refresh full fleet" : "Analyze full fleet"}</Button>{loading && <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>}</div>
    {disabled && !data && <p className="fleet-scan-control-note">Full-fleet analysis is unavailable in the local demo session.</p>}
    {!disabled && !requested && !data && !error && <p className="fleet-scan-control-note">Run only when whole-fleet counts, rankings, or exception review are needed.</p>}
    {loading && <p role="status" className="fleet-scan-control-status">Checking every owned performance page. Current rows remain usable while the scan runs.{data ? " The prior complete result remains visible while this refresh runs." : ""}</p>}
    {refreshError && <p role="alert" className="fleet-scan-control-status">{refreshError}</p>}
    {error && !data && <p role="alert" className="fleet-scan-control-status">{error} The current returned page remains the fallback.</p>}
    {partial && <p role="alert" className="fleet-scan-control-status">The latest scan did not prove complete coverage. {data ? "The prior complete result remains visible." : "Whole-fleet results stay hidden."}</p>}
  </div>;
}

/** Backwards-compatible export for the render harness and any external callers. */
export function FleetPerformanceScan({ identity, revision, onUnauthorized, analysis, compact = false }: HistoryContext & { analysis?: FleetScanResource; compact?: boolean; onData?: (data: FleetPerformanceScanData | null) => void }) {
  const local = useFleetPerformanceScan(identity, revision, onUnauthorized);
  return <FleetScanControl analysis={analysis ?? local} compact={compact} />;
}
