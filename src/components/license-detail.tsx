import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Clipboard, Check, LoaderCircle, MessageSquare, SlidersHorizontal, Waypoints } from "lucide-react";
import type { LicensePendingRewards, LicensesOverview, LicensePerformanceGroup, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, licenseDisplayName, maskIdentifier } from "../lib/license-display";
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
import { readWorkspaceHash } from "../lib/workspace-location";
import { operatorContextHref } from "../lib/operator-context";
import { createLicenseRouteRef, parseLicenseViewState, replaceLicenseViewState, resolveLicenseRouteRef, type LicenseDetailSection } from "../lib/navigation";

type License = NonNullable<LicensesOverview["licenses"]>[number];
type Performance = StatisticsOverview["licensePerformance"][number];
const detailSections: Array<{ value: LicenseDetailSection; label: string }> = [
  { value: "overview", label: "Overview" },
  { value: "history", label: "Rewards & uptime" },
  { value: "messages", label: "Messages" },
  { value: "identifiers", label: "Identifiers" },
];

const status = (value?: boolean | null) => value == null ? "Unavailable" : value ? "Yes" : "No";

function hasPending(value: string | null | undefined) {
  if (!value) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
}

function displayIdentifier(value: string | number | null | undefined, masked: boolean) {
  const text = value == null ? null : String(value);
  return maskIdentifier(text, masked || Boolean(text && text.length > 20), 8, 6);
}

function EvaluationBadge({ state }: { state?: LicenseEvaluationState }) {
  if (!state || state.status === "idle") return null;
  const label = state.status === "checking" ? "Checking" : state.status === "healthy" ? "Healthy" : state.status === "proxy" ? "Proxy detected" : state.status === "rate-limited" ? "Rate limited" : "Evaluation unavailable";
  const variant = state.status === "healthy" ? "success" : state.status === "proxy" ? "warning" : state.status === "rate-limited" ? "info" : "muted";
  return <Badge variant={variant}>{label}</Badge>;
}

function Facts({ title, rows }: { title: string; rows: Array<[string, string | number | null | undefined]> }) {
  return <Card className="license-detail-facts-panel"><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label}><dt className="metric-label">{label}</dt><dd className="mt-1 break-words text-sm font-medium text-[var(--text-strong)]">{value ?? "Not reported"}</dd></div>)}</dl></CardContent></Card>;
}

function tabId(value: LicenseDetailSection) { return `license-detail-tab-${value}`; }
function panelId(value: LicenseDetailSection) { return `license-detail-panel-${value}`; }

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
  const routeState = parseLicenseViewState();
  const routeLicenseId = typeof window === "undefined" ? null : new URLSearchParams(readWorkspaceHash().split("?")[1] ?? "").get("license");
  const routeIdentity = historyContext?.identity ?? "anonymous";
  const initialSection: LicenseDetailSection = resolveLicenseRouteRef(routeIdentity, routeLicenseId) === license.id && routeState.detailTab ? routeState.detailTab : "overview";
  const [section, setSection] = useState<LicenseDetailSection>(initialSection);
  const [displayAlias, setDisplayAlias] = useState(license.alias ?? "");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  const workspace = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<LicenseDetailSection, HTMLButtonElement | null>>>({});

  useEffect(() => {
    workspace.current?.scrollIntoView({ block: "start" });
    heading.current?.focus({ preventScroll: true });
  }, [license.id]);
  useEffect(() => setDisplayAlias(license.alias ?? ""), [license.id, license.alias]);
  useEffect(() => {
    const nextRouteState = parseLicenseViewState();
    const nextLicenseId = new URLSearchParams(readWorkspaceHash().split("?")[1] ?? "").get("license");
    setSection(resolveLicenseRouteRef(routeIdentity, nextLicenseId) === license.id && nextRouteState.detailTab ? nextRouteState.detailTab : "overview");
  }, [license.id, routeIdentity]);
  // Relative labels keep ageing while the page stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const updateSection = (value: LicenseDetailSection, focus = false) => {
    setSection(value);
    replaceLicenseViewState({ detailTab: value });
    if (focus) window.setTimeout(() => tabRefs.current[value]?.focus(), 0);
  };
  const handleTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>, current: LicenseDetailSection) => {
    const currentIndex = detailSections.findIndex(tab => tab.value === current);
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % detailSections.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + detailSections.length) % detailSections.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = detailSections.length - 1;
    else return;
    event.preventDefault();
    updateSection(detailSections[nextIndex].value, true);
  };
  const reviewLease = () => {
    updateSection("overview");
    window.setTimeout(() => document.getElementById("license-management")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };
  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(license.id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch { setCopied(false); }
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
  const connection = license.isOnline == null ? "Unavailable" : license.isOnline ? "Online" : "Offline";
  const binding = license.isBound == null ? "Unavailable" : license.isBound ? "Bound" : "Unbound";
  const lease = license.isLeased == null ? "Unavailable" : license.isLeased ? "Leased" : "Not leased";
  const identifier = displayIdentifier(license.id, masked);

  return <section ref={workspace} aria-label="License detail" className="license-workspace license-detail-workspace space-y-5">
    <div className="license-detail-topbar">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />Back to inventory</Button>
      {pagerVisible && <div className="license-detail-pager" role="group" aria-label="Move between licenses">
        <span className="license-detail-pager-count">{position != null && total != null ? `${position.toLocaleString()} of ${total.toLocaleString()}` : ""}</span>
        <Button variant="ghost" size="icon" onClick={onPrevious} disabled={!onPrevious} aria-label="Previous license" title="Previous license"><ChevronLeft size={16} aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" onClick={onNext} disabled={!onNext} aria-label="Next license" title="Next license"><ChevronRight size={16} aria-hidden="true" /></Button>
      </div>}
    </div>

    <header className="license-detail-header">
      <div className="license-detail-identity">
        <span aria-hidden="true" className={`status-dot ${license.isOnline === true ? "status-dot-live" : license.flagged === true ? "status-dot-warning" : ""}`} />
        <div className="min-w-0">
          <p className="license-detail-kicker">License workspace</p>
          <div className="license-detail-heading">
            <h2 id="license-detail-title" ref={heading} tabIndex={-1} className="license-detail-title">{licenseDisplayName(displayAlias, license.id)}</h2>
            <Badge variant={license.isOnline === true ? "success" : license.flagged === true ? "warning" : "muted"}>{connection}</Badge>
            {license.flagged && <Badge variant="warning">Flagged</Badge>}
            <EvaluationBadge state={evaluation} />
          </div>
          <p className="license-detail-subtitle">{license.deviceName || "Device not reported"} <span className="license-detail-sep" aria-hidden="true" /> <span className="license-detail-id">{identifier}</span></p>
          {groups && groups.length > 0 && <div className="license-detail-groups" aria-label="License groups">{groups.map((group, index) => <span key={group.id ?? group.name ?? index} className="license-detail-group">{group.name || (group.id ? displayIdentifier(group.id, masked) : null) || `Group ${index + 1}`}</span>)}</div>}
        </div>
      </div>
      <div className="license-detail-head-actions">
        {evaluable && <Button variant="outline" size="sm" disabled={!onEvaluate || evaluation?.status === "checking"} onClick={() => onEvaluate?.(license)} title={onEvaluate ? "Check where this leased license last connected from" : "Evaluation is wired by the dashboard shell"}>{evaluation?.status === "checking" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Waypoints size={14} aria-hidden="true" />}{evaluation?.status === "checking" ? "Evaluating…" : "Evaluate"}</Button>}
        <Button variant="ghost" size="sm" onClick={() => void copyId()} disabled={typeof navigator === "undefined" || !navigator.clipboard?.writeText}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}{copied && <Check size={14} aria-hidden="true" />}</Button>
      </div>
    </header>

    <div className="license-detail-state-grid" role="group" aria-label="License state summary">
      <div><span className="metric-label">Connection</span><strong>{connection}</strong><small>{license.isOnline == null ? "Provider status unavailable" : "Live status"}</small></div>
      <div><span className="metric-label">Ownership</span><strong>{binding}</strong><small>{license.isBound == null ? "Provider state unavailable" : "Account binding"}</small></div>
      <div><span className="metric-label">Lease</span><strong>{lease}</strong><small>{license.isLeased == null ? "Provider state unavailable" : license.leaseTo ? formatDate(license.leaseTo) : "Lease end not returned"}</small></div>
      <div><span className="metric-label">Attention</span><strong>{license.flagged ? "Flagged" : license.inTransit ? "In transit" : "None reported"}</strong><small>{license.flagged ? (license.flagReason || "Review required") : license.inTransit ? "Movement reported" : "No active flag"}</small></div>
    </div>

    {evaluation?.detail && <p className="license-detail-evaluation" role="status">{evaluation.detail}</p>}
    {historyContext && onAliasSaved && <LicenseAliasEditor licenseId={license.id} currentAlias={displayAlias} page={inventoryPage} onSaved={value => { setDisplayAlias(value); onAliasSaved(value); }} onUnauthorized={historyContext.onUnauthorized} mode="inline" />}

    <div className="license-detail-command-bar" role="group" aria-label="License quick actions">
      <div><p className="metric-label">Workspace actions</p><p className="license-detail-command-copy">Review the lease, conversation, and provider-linked records from this license.</p></div>
      <div className="license-detail-command-actions">
        <Button variant="outline" size="sm" disabled={!historyContext} onClick={reviewLease}><SlidersHorizontal size={14} aria-hidden="true" />Review lease</Button>
        <Button variant="outline" size="sm" disabled={!historyContext || license.isLeased !== true} title={license.isLeased === true ? "Open the lease-scoped ULO conversation" : "Messaging is available only for an active lease"} onClick={() => updateSection("messages", true)}><MessageSquare size={14} aria-hidden="true" />Message ULO</Button>
        <Button className="section-link" variant="ghost" size="sm" onClick={() => updateSection("history", true)}>Rewards <ArrowRight size={14} aria-hidden="true" /></Button>
        <a className="section-link" href={operatorContextHref("#/trends", { licenseId: createLicenseRouteRef(routeIdentity, license.id) })}>Trends <ArrowUpRight size={14} aria-hidden="true" /></a>
      </div>
    </div>

    <MetricStrip className="license-detail-metrics" label="License metrics" items={[
      { label: "Total earnings", value: performance ? formatRewardsUsd(performance.upsAllMicros) : "Not returned", details: [performance ? "Provider-reported lifetime" : "No live performance row", pendingValue ? `Pending ${formatRewardsUsd(pendingValue)} · ${unlockNote}` : "No pending rewards"] },
      { label: "Last day", value: performance ? formatRewardsUsd(performance.ups24hMicros) : "Not returned", details: ["UTC day"] },
      { label: "Last 7 days", value: performance ? formatRewardsUsd(performance.ups7dMicros) : "Not returned", details: ["Rolling window"] },
      { label: "7D uptime", value: (performance?.uptime7d ?? license.uptime) == null ? "Not returned" : formatUptime(performance?.uptime7d ?? license.uptime), details: [performance?.uptime7d != null ? "Live performance" : license.uptime != null ? "License snapshot" : "Not returned"] },
    ]} />

    <div role="tablist" aria-label="License detail sections" className="detail-tabs license-detail-tabs">
      {detailSections.map(tab => <button key={tab.value} ref={element => { tabRefs.current[tab.value] = element; }} id={tabId(tab.value)} type="button" role="tab" aria-selected={section === tab.value} aria-controls={panelId(tab.value)} tabIndex={section === tab.value ? 0 : -1} onClick={() => updateSection(tab.value)} onKeyDown={event => handleTabKey(event, tab.value)}>{tab.label}</button>)}
    </div>

    {section !== "overview" && <section id={panelId("overview")} role="tabpanel" hidden aria-labelledby={tabId("overview")} />}
    {section === "overview" && <section id={panelId("overview")} role="tabpanel" tabIndex={0} aria-labelledby={tabId("overview")} className="license-detail-tabpanel space-y-5">
      <div className="license-detail-panel-heading"><div><h3>Overview</h3><p>Current lease state, device facts, and the account signals that need attention.</p></div><span className="license-detail-panel-marker">Default view</span></div>
      <section className="license-detail-lease-workflow" aria-labelledby="license-lease-heading">
        <div className="license-detail-section-heading"><div><h3 id="license-lease-heading">Lease management</h3><p>Provider-reported lease details and guarded, readback-verified actions stay together here.</p></div><Badge variant="muted">Guarded</Badge></div>
        {historyContext ? <LicenseManagement licenseId={license.id} page={inventoryPage} reportedUptime={performance?.uptime7d ?? license.uptime} {...historyContext} /> : <p className="state-callout p-4 text-sm">Sign in to load lease details and guarded actions for this license.</p>}
      </section>
      <div className="grid gap-5 xl:grid-cols-2">
        <Facts title="Device & validation" rows={[["Device", license.deviceName], ["Last successful validation", checkIn ? formatTimestampUtc(checkIn) : null], ["Last check-in", checkIn ? formatRelativeTime(checkIn, now) : null], ["Reported uptime", formatUptime(performance?.uptime7d ?? license.uptime)], ["Bound", status(license.isBound)], ["Leased", status(license.isLeased)], ["Attested", status(license.attested)], ["Attestation tier", license.attestationTier]]} />
        {/* Facts renders a null as "Not reported", so a missing date has to stay
            null here. Passing formatDate(null) across as "—" made two rows in
            this panel contradict the convention the rest of it follows. */}
        <Facts title="Lease & activation" rows={[["Lease start", license.leaseFrom ? formatDate(license.leaseFrom) : null], ["Lease end", license.leaseTo ? formatDate(license.leaseTo) : null], ["Activation start", license.activationStartAt ? formatDate(license.activationStartAt) : null], ["Activation end", license.activationEndAt ? formatDate(license.activationEndAt) : null]]} />
        <Facts title="Earnings share" rows={[["UNO share", split ? split.unoPercentage + "%" : null], ["ULO share", split ? split.uloPercentage + "%" : null], ["Split source", split ? (split.source === "active-lease" ? "Active lease" : "License default") : null], ["Groups", groups == null ? "Unavailable" : groups.length ? groups.length.toLocaleString() + (groups.length === 1 ? " group" : " groups") : "No groups reported"]]} />
        {(license.flagged || license.inTransit) && <Facts title="Attention" rows={[["Flagged", status(license.flagged)], ["Flag reason", license.flagReason], ["In transit", status(license.inTransit)]]} />}
      </div>
    </section>}

    {section !== "history" && <section id={panelId("history")} role="tabpanel" hidden aria-labelledby={tabId("history")} />}
    {section === "history" && <section id={panelId("history")} role="tabpanel" tabIndex={0} aria-labelledby={tabId("history")} className="license-detail-tabpanel space-y-5">
      <div className="license-detail-panel-heading"><div><h3>History</h3><p>Rewards and uptime returned by Unetwork. Missing days remain unreported rather than being treated as zero.</p></div><span className="license-detail-panel-marker">UTC records</span></div>
      {historyContext ? <LicenseHistory key={license.id} licenseId={license.id} initiallyOpened compact distribution={license.distribution} pending={historyPending} {...historyContext} /> : <Card className="state-callout"><CardContent className="p-5 text-sm">Sign in to load this license’s reward and uptime history.</CardContent></Card>}
    </section>}

    {section !== "messages" && <section id={panelId("messages")} role="tabpanel" hidden aria-labelledby={tabId("messages")} />}
    {section === "messages" && <section id={panelId("messages")} role="tabpanel" tabIndex={0} aria-labelledby={tabId("messages")} className="license-detail-tabpanel space-y-5">
      <div className="license-detail-panel-heading"><div><h3>Messages</h3><p>Lease-scoped conversation and editable drafts for the selected ULO.</p></div><span className="license-detail-panel-marker">Provider conversation</span></div>
      {historyContext && license.isLeased === true ? <LicenseMessaging licenseId={license.id} page={inventoryPage} licenseAlias={displayAlias} {...historyContext} /> : <Card className="state-callout"><CardContent className="p-5 text-sm">Messaging is available only when this license has a provider-reported active lease.</CardContent></Card>}
    </section>}

    {section !== "identifiers" && <section id={panelId("identifiers")} role="tabpanel" hidden aria-labelledby={tabId("identifiers")} />}
    {section === "identifiers" && <section id={panelId("identifiers")} role="tabpanel" tabIndex={0} aria-labelledby={tabId("identifiers")} className="license-detail-tabpanel space-y-5">
      <div className="license-detail-panel-heading"><div><h3>Identifiers</h3><p>Technical identifiers are masked in the workspace. Use Copy ID when an exact value is required for an approved operator workflow.</p></div><span className="license-detail-panel-marker">Masked display</span></div>
      <Card className="license-identifiers-panel" aria-label="Technical identifiers"><CardHeader><CardTitle>Technical identifiers</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2"><div><dt className="metric-label">License ID</dt><dd className="mt-1 break-all font-mono text-sm font-medium text-[var(--text-strong)]">{displayIdentifier(license.id, masked)}</dd></div><div><dt className="metric-label">Node ID</dt><dd className="mt-1 break-all font-mono text-sm font-medium text-[var(--text-strong)]">{displayIdentifier(license.nodeId, masked)}</dd></div><div><dt className="metric-label">Chain ID</dt><dd className="mt-1 break-all font-mono text-sm font-medium text-[var(--text-strong)]">{displayIdentifier(license.chainId, masked)}</dd></div></dl><p className="panel-note mt-5">The visible values stay account-scoped and do not expose upstream identifiers in links, headings, or diagnostic labels.</p></CardContent></Card>
    </section>}
  </section>;
}
