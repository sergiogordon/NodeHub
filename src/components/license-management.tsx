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

type ReviewAction = "end" | "extend" | "settings";

function proposedEndDate(endAt: string | null | undefined, months: number) {
  if (!endAt) return null;
  const date = new Date(endAt);
  if (!Number.isFinite(date.valueOf())) return null;
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString();
}

function ManagementActions({ licenseId, isLeased, lease, settings }: { licenseId: string; isLeased: boolean | null | undefined; lease: LicenseManagementData["lease"]; settings: LicenseManagementData["settings"] }) {
  const [review, setReview] = useState<ReviewAction | null>(null);
  const [duration, setDuration] = useState(1);
  const [draftSettings, setDraftSettings] = useState(settings);
  useEffect(() => { setDraftSettings(settings); }, [settings]);
  const leaseState = isLeased === true ? "This license is currently leased." : isLeased === false ? "This license is not currently leased." : "The current lease state was not reported.";
  const proposedEnd = proposedEndDate(lease?.endAt, duration);
  return <details className="rounded-xl border border-[var(--border)] bg-[var(--surface-inset)]">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5 text-sm font-medium text-[var(--text-strong)]"><span>Management actions</span><Badge variant="muted">Verification pending</Badge></summary>
    <div className="grid gap-3 border-t border-[var(--border)] p-5 md:grid-cols-3">
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">End lease</p><Badge variant="muted">Review only</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{leaseState} Ending a lease may affect holder access and earnings.</p><Button className="mt-4 w-full" variant="outline" size="sm" onClick={() => setReview("end")} aria-label="Review ending this lease">Review end-lease action</Button></div>
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Extend lease</p><Badge variant="muted">Review only</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">The provider editor exposes a 1–12 month duration range. Direct extension versus request semantics are not verified.</p><label className="chart-control-label mt-4 flex w-full justify-between"><span>Additional months</span><select aria-label="Lease extension duration" className="ui-select" value={duration} onChange={event => setDuration(Number(event.target.value))}>{extensionDurations.map(months => <option key={months} value={months}>{months} month{months === 1 ? "" : "s"}</option>)}</select></label><Button className="mt-3 w-full" variant="outline" size="sm" onClick={() => setReview("extend")} aria-label="Review extending this lease">Review extension action</Button></div>
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Modify lease settings</p><Badge variant="muted">Review only</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">Draft future duration, share, minimum uptime, and marketplace visibility locally. Nothing is saved.</p>{draftSettings ? <fieldset className="mt-4 space-y-3"><label className="block text-xs text-[var(--text-muted)]">Share % (ULO)<input aria-label="Lease default share percentage" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={draftSettings.leaseDefaultSharePercentage} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultSharePercentage: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultSharePercentage.toFixed(2)}%</span></label><label className="block text-xs text-[var(--text-muted)]">Duration<input aria-label="Lease default duration" className="mt-1 w-full accent-[var(--accent)]" type="range" min="1" max="12" step="1" value={draftSettings.leaseDefaultDurationMonths} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultDurationMonths: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultDurationMonths.toFixed(2)} months</span></label><label className="block text-xs text-[var(--text-muted)]">Minimum uptime<input aria-label="Lease default minimum uptime" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={draftSettings.leaseDefaultMinUptimePercentage} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultMinUptimePercentage: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultMinUptimePercentage.toFixed(2)}%</span></label><label className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><input aria-label="Marketplace visibility" type="checkbox" checked={draftSettings.marketplaceOn} onChange={event => setDraftSettings({ ...draftSettings, marketplaceOn: event.target.checked })} />Marketplace visibility</label></fieldset> : <p className="mt-4 text-xs text-[var(--text-subtle)]">Settings controls are unavailable because the provider did not return them.</p>}<Button className="mt-4 w-full" variant="outline" size="sm" disabled={!draftSettings} onClick={() => setReview("settings")} aria-label="Review lease settings change">Review settings change</Button></div>
    </div>
    {review && <div role="region" aria-label="Lease action preview" className="border-t border-[var(--border)] p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-[var(--text-strong)]">{review === "end" ? "End-lease review" : review === "extend" ? "Extension review" : "Lease-settings review"}</h3><p className="panel-note mt-1">No request was sent. This is a local preview of the selected change.</p></div><Button variant="ghost" size="sm" onClick={() => setReview(null)}>Close review</Button></div><dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><div><dt className="metric-label">License</dt><dd className="mt-1 break-all text-sm font-medium">{licenseId}</dd></div>{review === "end" && <><div><dt className="metric-label">Current state</dt><dd className="mt-1 text-sm font-medium">{leaseState}</dd></div><div><dt className="metric-label">Current lease end</dt><dd className="mt-1 text-sm font-medium">{formatDate(lease?.endAt)}</dd></div></>}{review === "extend" && <><div><dt className="metric-label">Additional duration</dt><dd className="mt-1 text-sm font-medium">{duration.toFixed(2)} months</dd></div><div><dt className="metric-label">Current lease end</dt><dd className="mt-1 text-sm font-medium">{formatDate(lease?.endAt)}</dd></div><div><dt className="metric-label">Tentative end</dt><dd className="mt-1 text-sm font-medium">{proposedEnd ? formatDate(proposedEnd) : "Not calculable"}</dd></div></>}{review === "settings" && draftSettings && <><div><dt className="metric-label">Share % (ULO)</dt><dd className="mt-1 text-sm font-medium">{draftSettings.leaseDefaultSharePercentage.toFixed(2)}%</dd></div><div><dt className="metric-label">Duration</dt><dd className="mt-1 text-sm font-medium">{draftSettings.leaseDefaultDurationMonths.toFixed(2)} months</dd></div><div><dt className="metric-label">Minimum uptime</dt><dd className="mt-1 text-sm font-medium">{draftSettings.leaseDefaultMinUptimePercentage.toFixed(2)}%</dd></div><div><dt className="metric-label">Marketplace</dt><dd className="mt-1 text-sm font-medium">{draftSettings.marketplaceOn ? "Visible" : "Hidden"}</dd></div></>}</dl><p className="mt-4 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]">Final action unavailable: provider authorization, request-state rules, side effects, and exact post-action readback are not verified. NodeHub will not submit this change or choose between the provider’s direct-extension and request-extension paths.</p><Button className="mt-4" variant="outline" size="sm" disabled>Final action unavailable</Button></div>}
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
    <ManagementActions licenseId={licenseId} isLeased={data?.isLeased} lease={lease ?? null} settings={settings ?? null} />
  </section>;
}
