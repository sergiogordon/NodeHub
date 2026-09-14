import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Clipboard, Check, MessageSquare, SlidersHorizontal } from "lucide-react";
import type { LicensesOverview } from "../lib/bff-client";
import { formatDate } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { LicenseAliasEditor } from "./license-alias-editor";
import { LicenseManagement } from "./license-management";
import { LicenseMessaging } from "./license-messaging";
import { operatorContextHref } from "../lib/operator-context";

type License = NonNullable<LicensesOverview["licenses"]>[number];
const status = (value?: boolean | null) => value == null ? "Unavailable" : value ? "Yes" : "No";
function Facts({ title, rows }: { title: string; rows: Array<[string, string | number | null | undefined]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label}><dt className="metric-label">{label}</dt><dd className="mt-1 break-words text-sm font-medium text-[var(--text-strong)]">{value ?? "Not reported"}</dd></div>)}</dl></CardContent></Card>;
}

export function LicenseDetail({ license, onBack, historyContext, inventoryPage = 1, onAliasSaved }: { license: License; onBack: () => void; historyContext?: HistoryContext; inventoryPage?: number; onAliasSaved?: (alias: string) => void }) {
  const [section, setSection] = useState<"overview" | "history" | "messages" | "identifiers">("overview");
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: "start" }); }, [license.id]);
  const reviewLease = () => document.getElementById("license-management")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try { await navigator.clipboard.writeText(license.id); setCopied(true); window.setTimeout(() => setCopied(false), 1600); } catch { setCopied(false); }
  };
  return <section aria-label="License detail" className="license-workspace space-y-5">
    <Button variant="ghost" onClick={onBack}><ArrowLeft size={16} />Back to inventory</Button>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="brand-subtitle">License workspace</p><h2 ref={heading} tabIndex={-1} className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-strong)]">{license.alias || "Unnamed License"}</h2><p className="mt-2 font-mono text-sm text-[var(--text-muted)]">{license.id.slice(0, 10)}…{license.id.slice(-8)} · {license.deviceName || "Device not reported"}</p></div>
      <div className="flex flex-wrap items-center justify-end gap-2"><Badge variant={license.isOnline ? "success" : "muted"}>{license.isOnline == null ? "Status unavailable" : license.isOnline ? "Online" : "Offline"}</Badge>{license.flagged && <Badge variant="warning">Flagged</Badge>}</div>
    </div>
    <div className="license-detail-command-bar" aria-label="License quick actions"><div><p className="metric-label">Focused license</p><p className="license-detail-command-copy">Keep investigation, history, and review actions in this workspace.</p></div><div className="license-detail-command-actions"><Button variant="outline" size="sm" onClick={reviewLease}><SlidersHorizontal size={14} aria-hidden="true" />Review lease</Button><Button variant="outline" size="sm" disabled={license.isLeased !== true} title={license.isLeased === true ? "Open the lease-scoped ULO conversation" : "Messaging is available only for an active lease"} onClick={() => setSection("messages")}><MessageSquare size={14} aria-hidden="true" />Message ULO</Button><a className="section-link" href={operatorContextHref("#/rewards", { licenseId: license.id })}>Rewards <ArrowUpRight size={14} aria-hidden="true" /></a><a className="section-link" href={operatorContextHref("#/trends", { licenseId: license.id })}>Trends <ArrowUpRight size={14} aria-hidden="true" /></a><Button variant="ghost" size="sm" onClick={() => void copyId()} disabled={typeof navigator === "undefined" || !navigator.clipboard?.writeText}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}{copied && <Check size={14} aria-hidden="true" />}</Button></div></div>
    {historyContext && onAliasSaved && <LicenseAliasEditor licenseId={license.id} currentAlias={license.alias ?? ""} page={inventoryPage} onSaved={onAliasSaved} onUnauthorized={historyContext.onUnauthorized} />}
    <MetricStrip label="License status" items={[
      { label: "Reported uptime", value: formatUptime(license.uptime) },
      { label: "Bound", value: status(license.isBound) },
      { label: "Leased", value: status(license.isLeased) },
    ]} />
    <nav aria-label="License detail sections" className="detail-tabs pb-0">{(["overview", "history", "messages", "identifiers"] as const).map(value => <Button key={value} variant="ghost" aria-pressed={section === value} onClick={() => setSection(value)}>{value === "overview" ? "Overview" : value === "history" ? "Rewards & uptime" : value === "messages" ? "Messages" : "Identifiers"}</Button>)}</nav>
    {section === "overview" && <div className="space-y-5">
      {historyContext && <LicenseManagement licenseId={license.id} page={inventoryPage} reportedUptime={license.uptime} {...historyContext} />}
      <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Device & validation" rows={[["Device", license.deviceName], ["Last successful validation", formatDate(license.validationLastSuccessAt)], ["Attested", status(license.attested)], ["Attestation tier", license.attestationTier]]} />
      <Facts title="Lease & activation" rows={[["Lease start", formatDate(license.leaseFrom)], ["Lease end", formatDate(license.leaseTo)], ["Activation start", formatDate(license.activationStartAt)], ["Activation end", formatDate(license.activationEndAt)]]} />
      {(license.flagged || license.inTransit) && <Facts title="Attention" rows={[["Flagged", status(license.flagged)], ["Flag reason", license.flagReason], ["In transit", status(license.inTransit)]]} />}
      </div>
    </div>}
    {section === "history" && (historyContext ? <LicenseHistory key={license.id} licenseId={license.id} initiallyOpened compact {...historyContext} /> : <p className="text-sm text-[var(--text-muted)]">Sign in to load this license’s history.</p>)}
    {section === "messages" && (historyContext && license.isLeased === true ? <LicenseMessaging licenseId={license.id} page={inventoryPage} licenseAlias={license.alias} {...historyContext} /> : <Card className="state-callout"><CardContent className="p-5 text-sm">Messaging is available only when this license has a provider-reported active lease.</CardContent></Card>)}
    {section === "identifiers" && <Facts title="Technical identifiers" rows={[["License ID", license.id], ["Node ID", license.nodeId], ["Chain ID", license.chainId]]} />}
  </section>;
}
