import { AlertTriangle, ArrowRight, CheckCircle2, Clock3, Database, Gauge, WalletCards } from "lucide-react";
import type { DashboardSummary, StatisticsOverview } from "../lib/bff-client";
import { operatorContextHref } from "../lib/operator-context";
import { formatRewardsUsd } from "../lib/reward-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type AttentionKind = "urgent" | "review" | "info";
type AttentionItem = { id: string; kind: AttentionKind; title: string; detail: string; action: string; href?: string };

type AttentionInputs = {
  summary: DashboardSummary;
  summaryMissing: string[];
  summaryMissingLabels?: string[];
  statistics?: StatisticsOverview;
  statisticsMissing?: string[];
  statisticsMissingLabels?: string[];
  statisticsLoading?: boolean;
  statisticsError?: string | null;
  statisticsRefreshError?: string | null;
};

const positiveMicros = (value: string | null | undefined) => {
  if (value == null) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
};

// The operator reads this section top-down, so severity decides the order.
// Array#sort is stable, which keeps same-severity items in check order.
const KIND_RANK: Record<AttentionKind, number> = { urgent: 0, review: 1, info: 2 };

export function buildAttentionItems({ summary, summaryMissing, summaryMissingLabels = [], statistics, statisticsMissing = [], statisticsMissingLabels = [], statisticsLoading = false, statisticsError = null }: AttentionInputs): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (summaryMissing.length > 0) {
    const labels = (summaryMissingLabels.length ? summaryMissingLabels : summaryMissing).slice(0, 3).join(", ");
    items.push({ id: "account-data", kind: "urgent", title: "Some account data needs a retry", detail: `${labels}${summaryMissing.length > 3 ? " and more" : ""}. Missing values are not treated as zero.`, action: "Retry account reads" });
  }
  if (!statistics && !statisticsLoading && (statisticsMissing.length > 0 || statisticsError)) {
    const labels = (statisticsMissingLabels.length ? statisticsMissingLabels : statisticsMissing).slice(0, 2).join(", ");
    items.push({ id: "fleet-data", kind: "urgent", title: "Fleet signals are unavailable", detail: `${labels || "Current performance reads"} could not be loaded. No fleet health conclusion is claimed.`, action: "Open Nodes", href: operatorContextHref("#/nodes") });
  }
  // A performance page the read marks as missing stays missing: no flagged or
  // uptime conclusion is drawn from an incomplete source.
  const performanceMissing = statisticsMissing.includes("statistics.license-performance");
  if (performanceMissing && statistics && !statisticsLoading) {
    items.push({ id: "fleet-partial", kind: "review", title: "Fleet performance is only partially returned", detail: "Flagged and uptime signals are missing for this read, so no fleet health conclusion is claimed.", action: "Open Nodes", href: operatorContextHref("#/nodes") });
  }
  const performance = statistics && !performanceMissing ? statistics.licensePerformance ?? [] : [];
  const flagged = performance.filter(row => row.flagged === true).length;
  if (flagged > 0) items.push({ id: "flagged-licenses", kind: "urgent", title: `${flagged.toLocaleString()} flagged license${flagged === 1 ? "" : "s"} returned`, detail: "Provider-reported flags on the current performance page need review.", action: "Review flagged licenses", href: operatorContextHref("#/licenses", { status: "flagged" }) });
  const zeroUptime = performance.filter(row => row.uptime7d === 0).length;
  if (zeroUptime > 0) items.push({ id: "zero-uptime", kind: "review", title: `${zeroUptime.toLocaleString()} license${zeroUptime === 1 ? "" : "s"} report 0% uptime`, detail: "This is a returned 7-day value for the current page, not an inferred offline state.", action: "Inspect fleet performance", href: operatorContextHref("#/nodes") });
  if (positiveMicros(summary.pendingMicros)) items.push({ id: "pending-rewards", kind: "info", title: "Pending rewards are waiting", detail: `${formatRewardsUsd(summary.pendingMicros)} is reported as pending by the account summary.`, action: "Review rewards", href: operatorContextHref("#/rewards") });
  if ((summary.bridge.transitAssetCount ?? 0) > 0) items.push({ id: "bridge-transit", kind: "info", title: `${summary.bridge.transitAssetCount?.toLocaleString()} asset${summary.bridge.transitAssetCount === 1 ? "" : "s"} in transit`, detail: "The provider reports bridge activity that may need monitoring.", action: "Review bridge activity", href: operatorContextHref("#/bridge") });
  return items.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]);
}

function itemIcon(kind: AttentionKind) {
  if (kind === "urgent") return <AlertTriangle size={16} aria-hidden="true" />;
  if (kind === "review") return <Gauge size={16} aria-hidden="true" />;
  return <Clock3 size={16} aria-hidden="true" />;
}

function itemBadge(kind: AttentionKind) {
  return <Badge variant={kind === "urgent" ? "warning" : kind === "review" ? "info" : "muted"}>{kind === "urgent" ? "Needs review" : kind === "review" ? "Inspect" : "Monitor"}</Badge>;
}

export function AttentionCenter({ onRetry, ...inputs }: AttentionInputs & { onRetry?: () => Promise<void> }) {
  const items = buildAttentionItems(inputs);
  const pending = inputs.statisticsLoading && !inputs.statistics;
  const refreshNotice = inputs.statisticsRefreshError ?? (inputs.statisticsError && inputs.statistics ? "Fleet performance could not be refreshed. Showing the last successful snapshot." : null);
  return <Card className="attention-center" role="region" aria-label="Operator attention center">
    <CardHeader className="attention-center-header"><div><div className="attention-center-title"><CardTitle>Needs attention</CardTitle>{items.length > 0 ? <span className="attention-count">{items.length}</span> : null}</div><p className="panel-note mt-1">Exceptions and incomplete reads in the account data NodeHub has already returned.</p></div><span className="attention-source"><Database size={13} aria-hidden="true" />Current account reads</span></CardHeader>
    <CardContent>
      {/* Summary-derived items stay visible while the statistics read is pending. */}
      {pending ? <div className="attention-empty" role="status"><div className="attention-empty-icon"><Database size={16} aria-hidden="true" /></div><div><strong>Checking current fleet signals</strong><p>NodeHub is reading the returned performance page. No fleet-wide health conclusion is shown until it responds.</p></div></div> : null}
      {refreshNotice ? <p role="status" className="attention-refresh-notice">{refreshNotice}</p> : null}
      {items.length > 0 ? <div className="attention-list">{items.map(item => <div key={item.id} className={`attention-row attention-row-${item.kind}`}><span className="attention-row-icon">{itemIcon(item.kind)}</span><div className="attention-row-copy"><div className="attention-row-heading"><strong>{item.title}</strong>{itemBadge(item.kind)}</div><p>{item.detail}</p></div>{item.href ? <a className="attention-action" href={item.href}>{item.action}<ArrowRight size={14} aria-hidden="true" /></a> : <Button className="attention-action-button" variant="outline" size="sm" onClick={() => void onRetry?.()} disabled={!onRetry}>{item.action}<ArrowRight size={14} aria-hidden="true" /></Button>}</div>)}</div> : pending ? null : <div className="attention-empty attention-empty-clear" role="status"><div className="attention-empty-icon"><CheckCircle2 size={16} aria-hidden="true" /></div><div><strong>All clear</strong><p>No issues reported in the current account reads.</p></div></div>}
      {items.length > 0 && <p className="attention-footnote"><WalletCards size={13} aria-hidden="true" />Triage over returned reads, not a whole-fleet monitor.</p>}
    </CardContent>
  </Card>;
}
