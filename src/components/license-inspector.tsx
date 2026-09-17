import { ArrowRight, ArrowUpRight, Check, Clipboard, MessageSquare, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { operatorContextHref } from "../lib/operator-context";
import type { LicensePendingRewards, LicensesOverview, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, maskIdentifier } from "../lib/license-display";
import { formatUptime } from "../lib/uptime-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type License = NonNullable<LicensesOverview["licenses"]>[number];
type Performance = StatisticsOverview["licensePerformance"][number];
type ActionKind = "alias" | "management" | "messaging";

function stage(license: License, performance?: Performance) {
  if (license.flagged === true) return "Flagged";
  if (performance && performance.ups24hMicros > 0) return "Earning";
  if (license.isOnline === true) return "Reporting";
  if (license.isLeased === true) return "Leased";
  if (license.inTransit === true) return "In transit";
  if (license.isBound === true) return "Bound";
  return "Unassigned";
}

function tone(label: string): "success" | "warning" | "info" | "muted" {
  if (["Earning", "Reporting", "Bound"].includes(label)) return "success";
  if (label === "Flagged") return "warning";
  if (["Leased", "In transit"].includes(label)) return "info";
  return "muted";
}

function hasPending(value: string | null | undefined) {
  if (!value) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
}

export type LicenseEvaluationState = {
  status: "idle" | "checking" | "healthy" | "proxy" | "unavailable" | "rate-limited";
  detail?: string | null;
};

export function LicenseInspector({ license, performance, pendingRewards, pendingRewardsUnavailable, masked = false, onOpen, onAction }: { license: License; performance?: Performance; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable: boolean; masked?: boolean; onOpen: () => void; onAction: (action: ActionKind) => void }) {
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const currentStage = stage(license, performance);
  const pending = pendingRewards?.pendingByLicense[license.id];
  const pendingValue = hasPending(pending) ? pending : null;
  const uptime = performance?.uptime7d ?? license.uptime;
  const split = license.distribution;

  // Relative labels age on their own instead of waiting for the next reload.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(license.id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return <Card className="license-inspector" aria-label="Selected license inspector">
    <CardHeader className="license-inspector-header"><div className="min-w-0"><p className="license-inspector-kicker">Selected license</p><CardTitle className="truncate">{license.alias || "Unnamed License"}</CardTitle><p className="license-inspector-id" title={maskIdentifier(license.id, masked, 8, 6)}>{maskIdentifier(license.id, masked, 8, 6)}</p></div><Badge variant={tone(currentStage)}>{currentStage}</Badge></CardHeader>
    <CardContent>
      <dl className="license-inspector-facts">
        <div><dt>7D uptime</dt><dd>{formatUptime(uptime)}</dd></div>
        <div><dt>7D rewards</dt><dd>{performance ? formatRewardsUsd(performance.ups7dMicros) : "—"}</dd></div>
        <div><dt>Pending</dt><dd>{pendingRewards ? pendingValue ? formatRewardsUsd(pendingValue) : "—" : pendingRewardsUnavailable ? "Unavailable" : "—"}</dd></div>
        <div><dt>Lease ends</dt><dd>{formatDate(license.leaseTo)}</dd></div>
        <div><dt>UNO / ULO</dt><dd>{split ? `${split.unoPercentage}% / ${split.uloPercentage}%` : "Not returned"}</dd></div>
      </dl>
      <div className="license-inspector-status"><span className="license-chip-dot" aria-hidden="true" /><span title={license.validationLastSuccessAt ? formatTimestampUtc(license.validationLastSuccessAt) : undefined}>{license.validationLastSuccessAt ? `Validated ${formatRelativeTime(license.validationLastSuccessAt, now)}` : "Last validation not reported"}</span></div>
      <div className="license-inspector-actions">
        <Button size="sm" onClick={onOpen}><ArrowRight size={14} aria-hidden="true" />Open full workspace</Button>
        <Button size="sm" variant="outline" onClick={() => onAction("alias")}><SlidersHorizontal size={14} aria-hidden="true" />Set alias</Button>
        <Button size="sm" variant="outline" onClick={() => onAction("management")}><SlidersHorizontal size={14} aria-hidden="true" />Review lease</Button>
        <Button size="sm" variant="outline" disabled={license.isLeased !== true} title={license.isLeased === true ? "Open the lease-scoped ULO conversation" : "Messaging is available only for an active lease"} onClick={() => onAction("messaging")}><MessageSquare size={14} aria-hidden="true" />Message ULO</Button>
      </div>
      <div className="license-inspector-links">
        <a className="section-link" href={operatorContextHref("#/rewards", { licenseId: license.id })}>View rewards <ArrowUpRight size={14} aria-hidden="true" /></a>
        <a className="section-link" href={operatorContextHref("#/trends", { licenseId: license.id })}>View trends <ArrowUpRight size={14} aria-hidden="true" /></a>
        <Button className="license-copy-button" variant="ghost" size="sm" onClick={() => void copyId()} disabled={typeof navigator === "undefined" || !navigator.clipboard?.writeText}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}{copied && <Check size={14} aria-hidden="true" />}</Button>
      </div>
      <p className="license-inspector-note">Current returned row only. Open the full workspace for history, identifiers, and the provider-gated action review.</p>
    </CardContent>
  </Card>;
}
