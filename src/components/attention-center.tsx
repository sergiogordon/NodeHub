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
};

const positiveMicros = (value: string | null | undefined) => {
  if (value == null) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
};

export function buildAttentionItems({ summary, summaryMissing, summaryMissingLabels = [], statistics, statisticsMissing = [], statisticsMissingLabels = [], statisticsLoading = false }: AttentionInputs): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (summaryMissing.length > 0) {
    const labels = (summaryMissingLabels.length ? summaryMissingLabels : summaryMissing).slice(0, 3).join(", ");
    items.push({ id: "account-data", kind: "urgent", title: "Some account data needs a retry", detail: `${labels}${summaryMissing.length > 3 ? " and more" : ""}. Missing values are not treated as zero.`, action: "Retry account reads" });
  }
  if (!statistics && !statisticsLoading && statisticsMissing.length > 0) {
    const labels = (statisticsMissingLabels.length ? statisticsMissingLabels : statisticsMissing).slice(0, 2).join(", ");
    items.push({ id: "fleet-data", kind: "urgent", title: "Fleet signals are unavailable", detail: `${labels || "Current performance reads"} could not be loaded. No fleet health conclusion is claimed.`, action: "Open Nodes", href: operatorContextHref("#/nodes") });
  }
  const performance = statistics?.licensePerformance ?? [];
  const flagged = performance.filter(row => row.flagged === true).length;
  if (flagged > 0) items.push({ id: "flagged-licenses", kind: "urgent", title: `${flagged.toLocaleString()} flagged license${flagged === 1 ? "" : "s"} returned`, detail: "Provider-reported flags on the current performance page need review.", action: "Review flagged licenses", href: operatorContextHref("#/licenses", { status: "flagged" }) });
  const zeroUptime = performance.filter(row => row.uptime7d === 0).length;
  if (zeroUptime > 0) items.push({ id: "zero-uptime", kind: "review", title: `${zeroUptime.toLocaleString()} license${zeroUptime === 1 ? "" : "s"} report 0% uptime`, detail: "This is a returned 7-day value for the current page, not an inferred offline state.", action: "Inspect fleet performance", href: operatorContextHref("#/nodes") });
  if (positiveMicros(summary.pendingMicros)) items.push({ id: "pending-rewards", kind: "info", title: "Pending rewards are waiting", detail: `${formatRewardsUsd(summary.pendingMicros)} is reported as pending by the account summary.`, action: "Review rewards", href: operatorContextHref("#/rewards") });
  if ((summary.bridge.transitAssetCount ?? 0) > 0) items.push({ id: "bridge-transit", kind: "info", title: `${summary.bridge.transitAssetCount?.toLocaleString()} asset${summary.bridge.transitAssetCount === 1 ? "" : "s"} in transit`, detail: "The provider reports bridge activity that may need monitoring.", action: "Review bridge activity", href: operatorContextHref("#/bridge") });
  return items;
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
  return <Card className="attention-center" aria-label="Operator attention center">
    <CardHeader className="attention-center-header"><div><div className="attention-center-title"><CardTitle>Needs attention</CardTitle>{items.length > 0 ? <span className="attention-count">{items.length}</span> : null}</div><p className="panel-note mt-1">Provider-reported exceptions and incomplete reads from the current account view.</p></div><span className="attention-source"><Database size={13} aria-hidden="true" />Account-scoped reads</span></CardHeader>
    <CardContent>
      {/* Summary-derived items stay visible while the statistics read is pending. */}
      {pending ? <div className="attention-empty" role="status"><div className="attention-empty-icon"><Database size={16} aria-hidden="true" /></div><div><strong>Checking current fleet signals</strong><p>NodeHub is reading the returned performance page. No fleet-wide health conclusion is shown until it responds.</p></div></div> : null}
      {items.length > 0 ? <div className="attention-list">{items.map(item => <div key={item.id} className={`attention-row attention-row-${item.kind}`}><span className="attention-row-icon">{itemIcon(item.kind)}</span><div className="attention-row-copy"><div className="attention-row-heading"><strong>{item.title}</strong>{itemBadge(item.kind)}</div><p>{item.detail}</p></div>{item.href ? <a className="attention-action" href={item.href}>{item.action}<ArrowRight size={14} aria-hidden="true" /></a> : <Button className="attention-action-button" variant="outline" size="sm" onClick={() => void onRetry?.()} disabled={!onRetry}>{item.action}<ArrowRight size={14} aria-hidden="true" /></Button>}</div>)}</div> : pending ? null : <div className="attention-empty attention-empty-clear" role="status"><div className="attention-empty-icon"><CheckCircle2 size={16} aria-hidden="true" /></div><div><strong>No attention items from the current reads</strong><p>Returned account data has no flagged or zero-uptime rows, pending bridge assets, or incomplete sources to surface right now.</p></div></div>}
      <p className="attention-footnote"><WalletCards size={13} aria-hidden="true" />This is a triage view, not a whole-fleet monitor. Missing or paged provider data remains explicitly limited.</p>
    </CardContent>
  </Card>;
}
