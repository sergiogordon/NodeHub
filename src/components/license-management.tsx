import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { getLicenseManagement, type LicenseManagementData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate } from "../lib/reward-format";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";

function Facts({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-4 sm:grid-cols-2">{rows.map(([label, content]) => <div key={label}><dt className="text-xs text-[var(--text-subtle)]">{label}</dt><dd className="mt-1 text-sm font-medium tabular-nums text-[var(--text-strong)]">{content}</dd></div>)}</dl></CardContent></Card>;
}

const extensionDurations = Array.from({ length: 12 }, (_, index) => index + 1);

function ManagementActions({ isLeased, settings }: { isLeased: boolean | null | undefined; settings: LicenseManagementData["settings"] }) {
  const leaseState = isLeased === true ? "This license is currently leased." : isLeased === false ? "This license is not currently leased." : "The current lease state was not reported.";
  return <details className="rounded-xl border border-[var(--border)] bg-[var(--surface-inset)]">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5 text-sm font-medium text-[var(--text-strong)]"><span>Management actions</span><Badge variant="muted">Verification pending</Badge></summary>
    <div className="grid gap-3 border-t border-[var(--border)] p-5 md:grid-cols-3">
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">End lease</p><Badge variant="muted">Disabled</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{leaseState} Ending a lease may affect holder access and earnings.</p><Button className="mt-4 w-full" variant="outline" size="sm" disabled aria-label="Review ending this lease">Review end-lease action</Button></div>
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Extend lease</p><Badge variant="muted">Disabled</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">The provider editor exposes a 1–12 month duration range. Direct extension versus request semantics are not verified.</p><label className="chart-control-label mt-4 flex w-full justify-between"><span>Additional months</span><select aria-label="Lease extension duration" className="ui-select" disabled value="1" onChange={() => {}}>{extensionDurations.map(months => <option key={months} value={months}>{months} month{months === 1 ? "" : "s"}</option>)}</select></label><Button className="mt-3 w-full" variant="outline" size="sm" disabled aria-label="Review extending this lease">Review extension action</Button></div>
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Modify lease settings</p><Badge variant="muted">Disabled</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">Future duration, share, minimum uptime, and marketplace visibility are read-only until the write contract is accepted.</p>{settings ? <fieldset disabled className="mt-4 space-y-3"><label className="block text-xs text-[var(--text-muted)]">Share % (ULO)<input aria-label="Lease default share percentage" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={settings.leaseDefaultSharePercentage} readOnly /><span className="mt-1 block text-right tabular-nums">{settings.leaseDefaultSharePercentage.toFixed(2)}%</span></label><label className="block text-xs text-[var(--text-muted)]">Duration<input aria-label="Lease default duration" className="mt-1 w-full accent-[var(--accent)]" type="range" min="1" max="12" step="1" value={settings.leaseDefaultDurationMonths} readOnly /><span className="mt-1 block text-right tabular-nums">{settings.leaseDefaultDurationMonths.toFixed(2)} months</span></label><label className="block text-xs text-[var(--text-muted)]">Minimum uptime<input aria-label="Lease default minimum uptime" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={settings.leaseDefaultMinUptimePercentage} readOnly /><span className="mt-1 block text-right tabular-nums">{settings.leaseDefaultMinUptimePercentage.toFixed(2)}%</span></label><label className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><input aria-label="Marketplace visibility" type="checkbox" checked={settings.marketplaceOn} readOnly />Marketplace visibility</label></fieldset> : <p className="mt-4 text-xs text-[var(--text-subtle)]">Settings controls are unavailable because the provider did not return them.</p>}<Button className="mt-4 w-full" variant="outline" size="sm" disabled aria-label="Review lease settings change">Review settings change</Button></div>
    </div>
    <p className="px-5 pb-5 text-xs leading-5 text-[var(--text-subtle)]">NodeHub will add confirmation, fresh ownership checks, one-use action binding, and exact readback before any of these controls can submit a change.</p>
  </details>;
}

export function LicenseManagement({ licenseId, page, identity, revision, onUnauthorized }: HistoryContext & { licenseId: string; page: number }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseManagementData> | null>(null);
  const key = [identity, licenseId, page, revision, retry].join(":");
  useEffect(() => startResourceRead(key, signal => getLicenseManagement(licenseId, page, undefined, signal), setResult, onUnauthorized), [key, licenseId, page, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  const data = current?.data;
  if (!current || current.loading) return <Card><CardContent className="flex items-center gap-2 p-5 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading lease details…</CardContent></Card>;
  if (current.error && !data) return <Card className="state-callout"><CardHeader><CardTitle>Lease details</CardTitle></CardHeader><CardContent><p role="alert" className="text-sm">{current.error}</p><Button className="mt-4" variant="outline" size="sm" onClick={() => setRetry(number => number + 1)}>Retry lease details</Button></CardContent></Card>;
  const lease = data?.lease;
  const settings = data?.settings;
  return <section aria-label="License lease management" className="space-y-4">
    {(current.partial || current.error) && <p role="status" className="state-callout p-3 text-sm">Some lease details are unavailable. NodeHub is showing only the records that were returned.</p>}
    <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Current lease" rows={[
        ["Status", data?.isLeased == null ? "Not reported" : data.isLeased ? "Leased" : "Not leased"],
        ["Lease start", formatDate(lease?.startAt)],
        ["Lease end", formatDate(lease?.endAt)],
        ["Reward share", lease ? `${lease.sharePercentage.toFixed(2)}%` : "Not reported"],
        ["Minimum uptime", lease ? `${lease.minUptimePercentage.toFixed(2)}%` : "Not reported"],
      ]} />
      <Facts title="Future lease defaults" rows={[
        ["Marketplace", settings?.marketplaceOn == null ? "Not reported" : settings.marketplaceOn ? "Visible" : "Hidden"],
        ["Default duration", settings ? `${settings.leaseDefaultDurationMonths.toFixed(2)} months` : "Not reported"],
        ["Default reward share", settings ? `${settings.leaseDefaultSharePercentage.toFixed(2)}%` : "Not reported"],
        ["Default minimum uptime", settings ? `${settings.leaseDefaultMinUptimePercentage.toFixed(2)}%` : "Not reported"],
        ["Observed", data ? new Date(data.observedAt).toLocaleString() : "Not reported"],
      ]} />
    </div>
    <ManagementActions isLeased={data?.isLeased} settings={settings ?? null} />
  </section>;
}
