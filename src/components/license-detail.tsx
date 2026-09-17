import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, Clipboard, Check, LoaderCircle, MessageSquare, SlidersHorizontal, Waypoints } from "lucide-react";
import type { LicensePendingRewards, LicensesOverview, LicensePerformanceGroup, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, maskIdentifier } from "../lib/license-display";
import { formatUptime } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { LicenseAliasEditor } from "./license-alias-editor";
import { LicenseManagement } from "./license-management";
import { LicenseMessaging } from "./license-messaging";
import type { LicenseEvaluationState } from "./license-inspector";
import { operatorContextHref } from "../lib/operator-context";

type License = NonNullable<LicensesOverview["licenses"]>[number];
type Performance = StatisticsOverview["licensePerformance"][number];
const status = (value?: boolean | null) => value == null ? "Unavailable" : value ? "Yes" : "No";
function hasPending(value: string | null | undefined) {
  if (!value) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
}

function EvaluationBadge({ state }: { state?: LicenseEvaluationState }) {
  if (!state || state.status === "idle") return null;
  const label = state.status === "checking" ? "Checking" : state.status === "healthy" ? "Healthy" : state.status === "proxy" ? "Proxy detected" : state.status === "rate-limited" ? "Rate limited" : "Evaluation unavailable";
  const variant = state.status === "healthy" ? "success" : state.status === "proxy" ? "warning" : state.status === "rate-limited" ? "info" : "muted";
  return <Badge variant={variant}>{label}</Badge>;
}

function Facts({ title, rows }: { title: string; rows: Array<[string, string | number | null | undefined]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label}><dt className="metric-label">{label}</dt><dd className="mt-1 break-words text-sm font-medium text-[var(--text-strong)]">{value ?? "Not reported"}</dd></div>)}</dl></CardContent></Card>;
}

export function LicenseDetail({
  license, onBack, historyContext, inventoryPage = 1, onAliasSaved,
  position, total, onPrevious, onNext, pendingRewards, pendingRewardsUnavailable = false, performance, groups, masked = false, canEvaluate, evaluation, onEvaluate,
}: {
  license: License;
  onBack: () => void;
  historyContext?: HistoryContext;
  inventoryPage?: number;
  onAliasSaved?: (alias: string) => void;
  /** Where this license sits in the filtered list the operator came from. */
  position?: number;
  total?: number;
  onPrevious?: () => void;
  onNext?: () => void;
  pendingRewards?: LicensePendingRewards | null;
  pendingRewardsUnavailable?: boolean;
  performance?: Performance;
  groups?: LicensePerformanceGroup[] | null;
  masked?: boolean;
  canEvaluate?: boolean;
  evaluation?: LicenseEvaluationState;
  onEvaluate?: (license: License) => void;
}) {
  const [section, setSection] = useState<"overview" | "history" | "messages" | "identifiers">("overview");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  const workspace = useRef<HTMLElement>(null);
  useEffect(() => { workspace.current?.scrollIntoView({ block: "start" }); heading.current?.focus({ preventScroll: true }); }, [license.id]);
  // Relative labels keep ageing while the page stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "ArrowLeft" && onPrevious) { event.preventDefault(); onPrevious(); }
      if (event.key === "ArrowRight" && onNext) { event.preventDefault(); onNext(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onNext, onPrevious]);
  const reviewLease = () => document.getElementById("license-management")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try { await navigator.clipboard.writeText(license.id); setCopied(true); window.setTimeout(() => setCopied(false), 1600); } catch { setCopied(false); }
  };

  const pending = pendingRewards?.pendingByLicense[license.id] ?? null;
  const pendingValue = hasPending(pending) ? pending : null;
  const unlock = pendingRewards?.pendingUnlocks?.byLicense[license.id];
  const unlockNote = !pendingRewards
    ? pendingRewardsUnavailable ? "Provider scan unavailable" : "Loading provider scan"
    : unlock?.unlockState === "scheduled" && unlock.nextUnlockAt ? `Provider-reported availability ${formatDate(unlock.nextUnlockAt)}`
      : unlock?.unlockState === "none" ? "No future availability reported"
        : unlock?.unlockState === "unknown" ? "Availability date not reported"
          : "Availability timing not reported";
  const split = license.distribution;
  const historyPending = pendingRewards && pendingValue ? { amountMicros: pendingValue, unlockState: unlock?.unlockState ?? null, nextUnlockAt: unlock?.nextUnlockAt ?? null } : null;
  const evaluable = canEvaluate ?? (license.isLeased === true && license.isBound === true);
  const pagerVisible = position != null || total != null || onPrevious != null || onNext != null;
  const checkIn = license.validationLastSuccessAt;

  return <section ref={workspace} aria-label="License detail" className="license-workspace space-y-5">
    <div className="license-detail-topbar">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />Back to inventory</Button>
      {pagerVisible && <div className="license-detail-pager" role="group" aria-label="Move between licenses">
        <span className="license-detail-pager-count">{position != null && total != null ? `${position.toLocaleString()} of ${total.toLocaleString()}` : ""}</span>
        <Button variant="ghost" size="icon" onClick={onPrevious} disabled={!onPrevious} aria-label="Previous license" title="Previous license"><ChevronLeft size={16} aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" onClick={onNext} disabled={!onNext} aria-label="Next license" title="Next license"><ChevronRight size={16} aria-hidden="true" /></Button>
      </div>}
    </div>
    <div className="license-detail-header">
      <div className="min-w-0">
        <p className="license-detail-kicker">License workspace</p>
        <div className="license-detail-heading">
          <span aria-hidden="true" className={"status-dot " + (license.isOnline === true ? "status-dot-live" : license.flagged === true ? "status-dot-warning" : "")} />
          <h2 ref={heading} tabIndex={-1} className="license-detail-title">{license.alias || "Unnamed License"}</h2>
          <Badge variant={license.isOnline === true ? "success" : "muted"}>{license.isOnline == null ? "Status unavailable" : license.isOnline ? "Online" : "Offline"}</Badge>
          {license.flagged && <Badge variant="warning">Flagged</Badge>}
          <EvaluationBadge state={evaluation} />
        </div>
        <p className="license-detail-subtitle" title={maskIdentifier(license.id, masked, 8, 6)}>{license.deviceName || "Device not reported"} <span className="license-detail-sep" aria-hidden="true">·</span> <span className="license-detail-id">{maskIdentifier(license.id, masked, 8, 6)}</span></p>
        {groups && groups.length > 0 && <div className="license-detail-groups" aria-label="License groups">{groups.map((group, index) => <span key={group.id ?? group.name ?? index} className="license-detail-group">{group.name || group.id || `Group ${index + 1}`}</span>)}</div>}
      </div>
      <div className="license-detail-head-actions">
        {evaluable && <Button variant="outline" size="sm" disabled={!onEvaluate || evaluation?.status === "checking"} onClick={() => onEvaluate?.(license)} title={onEvaluate ? "Check where this leased license last connected from" : "Evaluation is wired by the dashboard shell"}>{evaluation?.status === "checking" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Waypoints size={14} aria-hidden="true" />}{evaluation?.status === "checking" ? "Evaluating…" : "Evaluate"}</Button>}
        <Button variant="ghost" size="sm" onClick={() => void copyId()} disabled={typeof navigator === "undefined" || !navigator.clipboard?.writeText}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}{copied && <Check size={14} aria-hidden="true" />}</Button>
      </div>
    </div>
    {evaluation?.detail && <p className="license-detail-evaluation" role="status">{evaluation.detail}</p>}
    <div className="license-detail-command-bar" aria-label="License quick actions"><div><p className="metric-label">Focused license</p><p className="license-detail-command-copy">Keep investigation, history, and review actions in this workspace.</p></div><div className="license-detail-command-actions"><Button variant="outline" size="sm" onClick={reviewLease}><SlidersHorizontal size={14} aria-hidden="true" />Review lease</Button><Button variant="outline" size="sm" disabled={license.isLeased !== true} title={license.isLeased === true ? "Open the lease-scoped ULO conversation" : "Messaging is available only for an active lease"} onClick={() => setSection("messages")}><MessageSquare size={14} aria-hidden="true" />Message ULO</Button><a className="section-link" href={operatorContextHref("#/rewards", { licenseId: license.id })}>Rewards <ArrowUpRight size={14} aria-hidden="true" /></a><a className="section-link" href={operatorContextHref("#/trends", { licenseId: license.id })}>Trends <ArrowUpRight size={14} aria-hidden="true" /></a></div></div>
    {historyContext && onAliasSaved && <LicenseAliasEditor licenseId={license.id} currentAlias={license.alias ?? ""} page={inventoryPage} onSaved={onAliasSaved} onUnauthorized={historyContext.onUnauthorized} />}
    <MetricStrip label="License earnings" items={[
      { label: "Total earnings", value: performance ? formatRewardsUsd(performance.upsAllMicros) : "Not returned", details: [performance ? "Provider-reported lifetime" : "No live performance row", pendingValue ? `Pending ${formatRewardsUsd(pendingValue)} · ${unlockNote}` : "No pending rewards"] },
      { label: "Last day", value: performance ? formatRewardsUsd(performance.ups24hMicros) : "Not returned", details: ["UTC day"] },
      { label: "Last 7 days", value: performance ? formatRewardsUsd(performance.ups7dMicros) : "Not returned", details: ["Rolling window"] },
    ]} />
    <nav aria-label="License detail sections" className="detail-tabs pb-0">{(["overview", "history", "messages", "identifiers"] as const).map(value => <Button key={value} variant="ghost" aria-pressed={section === value} onClick={() => setSection(value)}>{value === "overview" ? "Overview" : value === "history" ? "Rewards & uptime" : value === "messages" ? "Messages" : "Identifiers"}</Button>)}</nav>
    {section === "overview" && <div className="space-y-5">
      {historyContext && <LicenseManagement licenseId={license.id} page={inventoryPage} reportedUptime={performance?.uptime7d ?? license.uptime} {...historyContext} />}
      <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Device & validation" rows={[["Device", license.deviceName], ["Last successful validation", checkIn ? formatTimestampUtc(checkIn) : null], ["Last check-in", checkIn ? formatRelativeTime(checkIn, now) : null], ["Reported uptime", formatUptime(performance?.uptime7d ?? license.uptime)], ["Bound", status(license.isBound)], ["Leased", status(license.isLeased)], ["Attested", status(license.attested)], ["Attestation tier", license.attestationTier]]} />
      <Facts title="Lease & activation" rows={[["Lease start", formatDate(license.leaseFrom)], ["Lease end", formatDate(license.leaseTo)], ["Activation start", formatDate(license.activationStartAt)], ["Activation end", formatDate(license.activationEndAt)]]} />
      <Facts title="Earnings share" rows={[["UNO share", split ? split.unoPercentage + "%" : null], ["ULO share", split ? split.uloPercentage + "%" : null], ["Split source", split ? (split.source === "active-lease" ? "Active lease" : "License default") : null], ["Groups", groups == null ? "Unavailable" : groups.length ? groups.length.toLocaleString() + (groups.length === 1 ? " group" : " groups") : "No groups reported"]]} />
      {(license.flagged || license.inTransit) && <Facts title="Attention" rows={[["Flagged", status(license.flagged)], ["Flag reason", license.flagReason], ["In transit", status(license.inTransit)]]} />}
      </div>
    </div>}
    {section === "history" && (historyContext ? <LicenseHistory key={license.id} licenseId={license.id} initiallyOpened compact distribution={license.distribution} pending={historyPending} {...historyContext} /> : <p className="text-sm text-[var(--text-muted)]">Sign in to load this license’s history.</p>)}
    {section === "messages" && (historyContext && license.isLeased === true ? <LicenseMessaging licenseId={license.id} page={inventoryPage} licenseAlias={license.alias} {...historyContext} /> : <Card className="state-callout"><CardContent className="p-5 text-sm">Messaging is available only when this license has a provider-reported active lease.</CardContent></Card>)}
    {section === "identifiers" && <Facts title="Technical identifiers" rows={[["License ID", maskIdentifier(license.id, masked, 8, 6)], ["Node ID", maskIdentifier(license.nodeId, masked, 8, 6)], ["Chain ID", license.chainId]]} />}
  </section>;
}
