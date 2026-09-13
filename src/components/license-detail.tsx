import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { LicensesOverview } from "../lib/bff-client";
import { formatDate } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { LicenseAliasEditor } from "./license-alias-editor";
import { LicenseManagement } from "./license-management";

type License = NonNullable<LicensesOverview["licenses"]>[number];
const status = (value?: boolean | null) => value == null ? "Unavailable" : value ? "Yes" : "No";
function Facts({ title, rows }: { title: string; rows: Array<[string, string | number | null | undefined]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label}><dt className="text-xs text-[var(--text-subtle)]">{label}</dt><dd className="mt-1 break-words text-sm font-medium text-[var(--text-strong)]">{value ?? "Not reported"}</dd></div>)}</dl></CardContent></Card>;
}

export function LicenseDetail({ license, onBack, historyContext, inventoryPage = 1, onAliasSaved }: { license: License; onBack: () => void; historyContext?: HistoryContext; inventoryPage?: number; onAliasSaved?: (alias: string) => void }) {
  const [section, setSection] = useState<"overview" | "history" | "identifiers">("overview");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: "start" }); }, [license.id]);
  return <section aria-label="License detail" className="license-workspace space-y-5">
    <Button variant="ghost" onClick={onBack}><ArrowLeft size={16} />Back to inventory</Button>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="brand-subtitle">License workspace</p><h2 ref={heading} tabIndex={-1} className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-strong)]">{license.alias || "Unnamed license"}</h2><p className="mt-2 text-sm text-[var(--text-muted)]">{license.id.slice(0, 10)}…{license.id.slice(-8)} · {license.deviceName || "Device not reported"}</p></div>
      <div className="flex flex-wrap gap-2"><Badge variant={license.isOnline ? "success" : "muted"}>{license.isOnline == null ? "Status unavailable" : license.isOnline ? "Online" : "Offline"}</Badge>{license.flagged && <Badge variant="warning">Flagged</Badge>}</div>
    </div>
    {historyContext && onAliasSaved && <LicenseAliasEditor licenseId={license.id} currentAlias={license.alias ?? ""} page={inventoryPage} onSaved={onAliasSaved} onUnauthorized={historyContext.onUnauthorized} />}
    <div className="grid gap-3 sm:grid-cols-3">{[["Reported uptime", formatUptime(license.uptime)], ["Bound", status(license.isBound)], ["Leased", status(license.isLeased)]].map(([label, value]) => <Card className="metric-panel" key={label}><CardContent className="p-5"><p className="metric-label">{label}</p><p className="metric-value mt-2">{value}</p></CardContent></Card>)}</div>
    <nav aria-label="License detail sections" className="detail-tabs flex flex-wrap gap-2 border-b border-[var(--border)] pb-3">{(["overview", "history", "identifiers"] as const).map(value => <Button key={value} variant={section === value ? "outline" : "ghost"} aria-pressed={section === value} onClick={() => setSection(value)}>{value === "overview" ? "Overview" : value === "history" ? "Rewards & uptime" : "Identifiers"}</Button>)}</nav>
    {section === "overview" && <div className="space-y-5">
      {historyContext && <LicenseManagement licenseId={license.id} page={inventoryPage} reportedUptime={license.uptime} {...historyContext} />}
      <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Device & validation" rows={[["Device", license.deviceName], ["Last successful validation", formatDate(license.validationLastSuccessAt)], ["Attested", status(license.attested)], ["Attestation tier", license.attestationTier]]} />
      <Facts title="Lease & activation" rows={[["Lease start", formatDate(license.leaseFrom)], ["Lease end", formatDate(license.leaseTo)], ["Activation start", formatDate(license.activationStartAt)], ["Activation end", formatDate(license.activationEndAt)]]} />
      {(license.flagged || license.inTransit) && <Facts title="Attention" rows={[["Flagged", status(license.flagged)], ["Flag reason", license.flagReason], ["In transit", status(license.inTransit)]]} />}
      </div>
    </div>}
    {section === "history" && (historyContext ? <LicenseHistory key={license.id} licenseId={license.id} initiallyOpened compact {...historyContext} /> : <p className="text-sm text-slate-600">Sign in to load this license’s history.</p>)}
    {section === "identifiers" && <Facts title="Technical identifiers" rows={[["License ID", license.id], ["Node ID", license.nodeId], ["Chain ID", license.chainId]]} />}
  </section>;
}
