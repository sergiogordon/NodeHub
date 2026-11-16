import { useEffect, useRef, useState } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { getLicenseManagement, type LicenseManagementData } from "../lib/bff-client";
import { END_LEASE_ACKNOWLEDGEMENT, LeaseActionError, confirmLeaseAction, leaseActionErrorMessage, previewLeaseAction, type LeaseActionPreview } from "../lib/lease-actions";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { maskIdentifier } from "../lib/license-display";
import { formatLeaseRemaining } from "../lib/lease-display";
import { formatUptime, formatUptimeCompliance } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";

function Facts({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-4 sm:grid-cols-2">{rows.map(([label, content]) => <div key={label}><dt className="text-xs text-[var(--text-subtle)]">{label}</dt><dd className="mt-1 text-sm font-medium tabular-nums text-[var(--text-strong)]">{content}</dd></div>)}</dl></CardContent></Card>;
}

function formatReportedDate(value?: string | null) {
  const formatted = formatDate(value);
  return formatted === "—" ? "Not reported" : formatted;
}

const extensionDurations = Array.from({ length: 12 }, (_, index) => index + 1);
type ReviewAction = "end" | "extend" | "request" | "settings";

function ActionPreview({ review, preview, busy, confirmed, acknowledgement, onConfirmed, onAcknowledgement, onConfirm }: { review: ReviewAction; preview: LeaseActionPreview; busy: boolean; confirmed: boolean; acknowledgement: string; onConfirmed: (value: boolean) => void; onAcknowledgement: (value: string) => void; onConfirm: () => void }) {
  let rows: Array<[string, string]> = [["License", maskIdentifier(preview.licenseId, true, 8, 6)]];
  if (review === "end") {
    rows = rows.concat([
      ["Current state", preview.before.isLeased == null ? "Not reported" : preview.before.isLeased ? "Leased" : "Not leased"],
      ["Current lease end", formatReportedDate(preview.before.leaseEndAt)],
    ]);
  } else if (review === "extend" || review === "request") {
    rows = rows.concat([
      [review === "request" ? "Requested duration" : "Additional duration", `${(preview.proposed.additionalDurationMonths ?? preview.proposed.requestedDurationMonths)?.toFixed(2) ?? "—"} months`],
      ["Current lease end", formatReportedDate(preview.before.leaseEndAt)],
      ...(review === "request" ? [["Result", "Pending provider request state"] as [string, string]] : [["Tentative end", formatReportedDate(preview.proposed.tentativeLeaseEndAt)] as [string, string]]),
      ...(review === "extend" ? [["Provider price", "Not reported"] as [string, string], ["Additional effects", "Unverified"] as [string, string]] : []),
    ]);
  } else {
    rows = rows.concat([["Scope", preview.scope === "future defaults only" ? "Future defaults only; existing leases do not change" : "Future lease defaults and marketplace visibility"]]);
  }
  return <>
    <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{rows.map(([label, value]) => <div key={label}><dt className="metric-label">{label}</dt><dd className="mt-1 break-words text-sm font-medium">{value}</dd></div>)}</dl>
    {review === "extend" && <p role="note" className="mt-4 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]">Unetwork’s extension screen does not show a price. Check current provider pricing and terms before submitting; NodeHub cannot quote a charge or verify additional provider effects.</p>}
    {review === "extend" && <p role="note" className="mt-4 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]">The displayed end date is a tentative estimate from the provider’s visible calendar rule. The provider’s committed expiry calculation was not available for read-only verification; NodeHub checks the new end against a fresh provider read after submission.</p>}
    {review === "settings" && preview.before.settings && <div className="mt-5 overflow-x-auto rounded-lg border border-[var(--border)]"><table className="w-full min-w-96 text-left text-sm"><caption className="sr-only">Current and proposed lease settings</caption><thead><tr className="border-b border-[var(--border)] text-xs text-[var(--text-subtle)]"><th scope="col" className="px-4 py-3 font-medium">Setting</th><th scope="col" className="px-4 py-3 font-medium">Current</th><th scope="col" className="px-4 py-3 font-medium">Proposed</th></tr></thead><tbody className="divide-y divide-[var(--border-soft)]"><tr><th scope="row" className="px-4 py-3 font-medium text-[var(--text-strong)]">Share % (ULO)</th><td className="px-4 py-3 tabular-nums">{preview.before.settings.leaseDefaultSharePercentage.toFixed(2)}%</td><td className="px-4 py-3 tabular-nums">{preview.proposed.leaseDefaultSharePercentage?.toFixed(2) ?? "—"}%</td></tr><tr><th scope="row" className="px-4 py-3 tabular-nums">Duration</th><td className="px-4 py-3 tabular-nums">{preview.before.settings.leaseDefaultDurationMonths.toFixed(2)} months</td><td className="px-4 py-3 tabular-nums">{preview.proposed.leaseDefaultDurationMonths?.toFixed(2) ?? "—"} months</td></tr><tr><th scope="row" className="px-4 py-3 font-medium text-[var(--text-strong)]">Minimum uptime</th><td className="px-4 py-3 tabular-nums">{preview.before.settings.leaseDefaultMinUptimePercentage.toFixed(2)}%</td><td className="px-4 py-3 tabular-nums">{preview.proposed.leaseDefaultMinUptimePercentage?.toFixed(2) ?? "—"}%</td></tr><tr><th scope="row" className="px-4 py-3 font-medium text-[var(--text-strong)]">Marketplace</th><td className="px-4 py-3">{preview.before.settings.marketplaceOn ? "Visible" : "Hidden"}</td><td className="px-4 py-3">{preview.proposed.marketplaceOn == null ? "Not reported" : preview.proposed.marketplaceOn ? "Visible" : "Hidden"}</td></tr></tbody></table></div>}
    {preview.liveAccepted && review === "end" ? <><label className="mt-4 block text-sm text-[var(--text-strong)]">Type {END_LEASE_ACKNOWLEDGEMENT} to confirm this irreversible revoke.<input aria-label="Type REVOKE LEASE to confirm this irreversible revoke" className="ui-field mt-2 w-full" value={acknowledgement} autoComplete="off" spellCheck={false} onChange={event => onAcknowledgement(event.target.value)} /></label><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">NodeHub will make one upstream request and use a fresh account read to verify the result. A wrong phrase sends nothing.</p><Button className="mt-4" size="sm" disabled={busy || acknowledgement !== END_LEASE_ACKNOWLEDGEMENT} onClick={onConfirm}>{busy ? "Submitting and verifying…" : "Revoke lease now"}</Button></> : preview.liveAccepted ? <><label className="mt-4 flex items-start gap-2 text-sm"><input aria-label={review === "extend" ? "Confirm lease extension and provider terms" : `Confirm ${review} lease action`} type="checkbox" checked={confirmed} onChange={event => onConfirmed(event.target.checked)} /><span>{review === "extend" ? `I reviewed Unetwork’s pricing and terms outside NodeHub and want to extend this lease by ${preview.proposed.additionalDurationMonths} month${preview.proposed.additionalDurationMonths === 1 ? "" : "s"}.` : "I confirm these exact terms."} NodeHub will make one upstream request and use a fresh account read to verify the result.</span></label><Button className="mt-4" size="sm" disabled={busy || !confirmed} onClick={onConfirm}>{busy ? "Submitting and verifying…" : review === "extend" ? "Extend lease now" : "Confirm and submit"}</Button></> : <p role="note" className="mt-4 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]"><strong className="font-medium text-[var(--text-strong)]">Final action unavailable.</strong> No request was sent because this deployment has not enabled this provider action.</p>}
  </>;
}

function ManagementActions({ licenseId, page, isLeased, lease, settings, onUnauthorized, onChanged }: { licenseId: string; page: number; isLeased: boolean | null | undefined; lease: LicenseManagementData["lease"]; settings: LicenseManagementData["settings"]; onUnauthorized: () => void; onChanged: () => void }) {
  const [review, setReview] = useState<ReviewAction | null>(null);
  const [duration, setDuration] = useState(1);
  const [draftSettings, setDraftSettings] = useState(settings);
  const [preview, setPreview] = useState<LeaseActionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [acknowledgement, setAcknowledgement] = useState("");
  const [notice, setNotice] = useState("");
  const leaseActionsAvailable = isLeased === true;
  const leaseEndTimestamp = lease?.endAt ? Date.parse(lease.endAt) : NaN;
  const extensionAvailable = leaseActionsAvailable && Number.isFinite(leaseEndTimestamp) && leaseEndTimestamp > Date.now();
  useEffect(() => { setDraftSettings(settings); }, [settings]);
  const leaseState = isLeased === true ? "This license is currently leased." : isLeased === false ? "This license is not currently leased." : "The current lease state was not reported.";

  async function requestPreview(action: ReviewAction) {
    if (action === "settings" && !draftSettings) return;
    const request = action === "end"
      ? { action: "end" as const, licenseId, page }
      : action === "extend" || action === "request"
        ? { action, licenseId, page, durationMonths: duration }
        : { action: "settings" as const, licenseId, page, leaseDefaultDurationMonths: draftSettings!.leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage: draftSettings!.leaseDefaultMinUptimePercentage, leaseDefaultSharePercentage: draftSettings!.leaseDefaultSharePercentage, marketplaceOn: draftSettings!.marketplaceOn };
    setReview(action); setPreview(null); setConfirmed(false); setAcknowledgement(""); setError(""); setNotice(""); setBusy(true);
    try { setPreview(await previewLeaseAction(request)); }
    catch (caught) {
      if (caught instanceof LeaseActionError && caught.status === 401) onUnauthorized();
      setError(leaseActionErrorMessage(caught instanceof LeaseActionError ? caught.code : "LEASE_ACTION_PREVIEW_FAILED"));
    } finally { setBusy(false); }
  }

  async function confirm() {
    if (!preview || !confirmed || busy) return;
    setBusy(true); setError("");
    try {
      const result = await confirmLeaseAction(preview.confirmationId, preview.action, licenseId, undefined, fetch, preview.action === "end" ? acknowledgement : undefined);
      if (result.state === "verified") {
        setReview(null); setPreview(null); setConfirmed(false); setAcknowledgement(""); setNotice(preview.action === "settings" && preview.scope === "future defaults only" ? "Future defaults only saved and verified. Existing leases do not change." : "Lease action completed and the new account state was verified with Unetwork."); onChanged();
      } else if (preview.action === "end") {
        setAcknowledgement("");
        setError("NodeHub sent one revoke but the fresh account read does not show the lease ended. NodeHub did not retry.");
      } else {
        setConfirmed(false);
        const priorEnd = formatReportedDate(result.before.leaseEndAt);
        const observedEnd = formatReportedDate(result.after?.leaseEndAt);
        setError(`NodeHub sent one extension request but could not confirm the provider's resulting date. The fresh read reports ${observedEnd}; before submission it reported ${priorEnd}. NodeHub did not retry. Check this license in Unetwork; if its state is unchanged or unclear, contact Unetwork support before trying again because the original request could still be processed.`);
      }
    } catch (caught) {
      if (caught instanceof LeaseActionError && caught.status === 401) onUnauthorized();
      setError(leaseActionErrorMessage(caught instanceof LeaseActionError ? caught.code : "LEASE_ACTION_CONFIRM_FAILED"));
      setConfirmed(false);
    } finally { setBusy(false); }
  }

  return <details open className="license-management-actions rounded-xl border border-[var(--border)] bg-[var(--surface-inset)]">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5 text-sm font-medium text-[var(--text-strong)]"><span>Management actions: revoke, extend, settings</span><span className="flex items-center gap-2"><Badge variant="muted">Guarded</Badge><ChevronRight className="management-caret shrink-0" size={16} aria-hidden="true" /></span></summary>
    <div className="grid gap-3 border-t border-[var(--border)] p-5 md:grid-cols-3">
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Revoke lease</p><Badge variant="muted">Irreversible</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{leaseState} Revoking a lease may affect holder access and earnings.</p>{leaseActionsAvailable ? <Button className="mt-4 w-full" variant="outline" size="sm" disabled={busy} onClick={() => void requestPreview("end")} aria-label="Review revoking this lease">Review revoke-lease action</Button> : <p role="status" className="mt-4 text-xs text-[var(--text-subtle)]">No active lease to revoke.</p>}</div>
      <div className="rounded-lg border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Extend lease</p><Badge variant="muted">Owner action</Badge></div><p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">Extend this active lease directly through Unetwork. Choose 1–12 additional months; the provider does not report a price in its extension screen.</p><label className="chart-control-label mt-4 flex w-full justify-between"><span>Additional months</span><select aria-label="Lease extension duration" className="ui-select" value={duration} onChange={event => setDuration(Number(event.target.value))}>{extensionDurations.map(months => <option key={months} value={months}>{months} month{months === 1 ? "" : "s"}</option>)}</select></label>{extensionAvailable ? <Button className="mt-3 w-full" variant="outline" size="sm" disabled={busy} onClick={() => void requestPreview("extend")} aria-label="Review direct lease extension">Review lease extension</Button> : <p role="status" className="mt-3 text-xs text-[var(--text-subtle)]">{leaseActionsAvailable ? Number.isFinite(leaseEndTimestamp) ? "This lease has expired; NodeHub will not submit an extension." : "The lease end is unavailable; refresh before extending." : "No active lease to extend."}</p>}</div>
      <div className="rounded-lg border border-[var(--border)] p-4">
        <div className="flex items-start justify-between gap-2"><p className="text-sm font-medium text-[var(--text-strong)]">Modify lease settings</p><Badge variant="muted">Future defaults</Badge></div>
        <p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">Set future duration, share, minimum uptime, and marketplace visibility. NodeHub rechecks the current settings before the review, makes one upstream request after your confirmation, and verifies the new defaults with a fresh account read.</p>
        {draftSettings ? <fieldset className="mt-4 space-y-3">
          <legend className="sr-only">Default lease settings</legend>
          <label className="block text-xs text-[var(--text-muted)]">Share % (ULO)<input aria-label="Lease default share percentage" name="lease-default-share-percentage" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={draftSettings.leaseDefaultSharePercentage} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultSharePercentage: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultSharePercentage.toFixed(2)}%</span></label>
          <label className="block text-xs text-[var(--text-muted)]">Duration<input aria-label="Lease default duration" name="lease-default-duration-months" className="mt-1 w-full accent-[var(--accent)]" type="range" min="1" max="12" step="1" value={draftSettings.leaseDefaultDurationMonths} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultDurationMonths: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultDurationMonths.toFixed(2)} months</span></label>
          <label className="block text-xs text-[var(--text-muted)]">Minimum uptime<input aria-label="Lease default minimum uptime" name="lease-default-min-uptime-percentage" className="mt-1 w-full accent-[var(--accent)]" type="range" min="0" max="100" step="1" value={draftSettings.leaseDefaultMinUptimePercentage} onChange={event => setDraftSettings({ ...draftSettings, leaseDefaultMinUptimePercentage: Number(event.target.value) })} /><span className="mt-1 block text-right tabular-nums">{draftSettings.leaseDefaultMinUptimePercentage.toFixed(2)}%</span></label>
          <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><input aria-label="Marketplace visibility" name="marketplace-visibility" type="checkbox" checked={draftSettings.marketplaceOn} onChange={event => setDraftSettings({ ...draftSettings, marketplaceOn: event.target.checked })} />Marketplace visibility</label>
        </fieldset> : <p className="mt-4 text-xs text-[var(--text-subtle)]">Settings controls are unavailable because the provider did not return them.</p>}
        <Button className="mt-4 w-full" variant="outline" size="sm" disabled={!draftSettings || busy} onClick={() => void requestPreview("settings")} aria-label="Review lease settings change">Review settings change</Button>
      </div>
    </div>
    {review && <div role="region" aria-label="Lease action preview" className="border-t border-[var(--border)] p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-[var(--text-strong)]">{review === "end" ? "Revoke-lease review" : review === "extend" ? "Direct-extension review" : review === "request" ? "Extension-request review" : "Lease-settings review"}</h3><p className="panel-note mt-1">NodeHub rechecked the current account-scoped record for this preview.</p></div><Button variant="ghost" size="sm" onClick={() => { setReview(null); setPreview(null); setConfirmed(false); setAcknowledgement(""); setError(""); }}>Close review</Button></div>{busy && <p role="status" className="mt-4 flex items-center gap-2 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />{preview ? "Waiting for the upstream result…" : "Rechecking current license facts…"}</p>}{error && <p role="alert" className="state-callout mt-4 p-3 text-sm">{error}</p>}{preview && <ActionPreview review={review} preview={preview} busy={busy} confirmed={confirmed} acknowledgement={acknowledgement} onConfirmed={setConfirmed} onAcknowledgement={setAcknowledgement} onConfirm={() => void confirm()} />}</div>}
    <p className="px-5 pb-5 text-xs leading-5 text-[var(--text-subtle)]">NodeHub binds every preview to your server session and selected license. A provider write is attempted only behind the explicit live-acceptance gate and is never reported as successful without a fresh readback.</p>
    {notice && <p role="status" className="px-5 pb-5 text-sm text-[var(--text-muted)]">{notice}</p>}
  </details>;
}

export function LicenseManagement({ licenseId, page, identity, revision, onUnauthorized, reportedUptime }: HistoryContext & { licenseId: string; page: number; reportedUptime?: number | null }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseManagementData> | null>(null);
  const readIdentity = [identity, licenseId, page, revision].join(":");
  const resultRef = useRef<Resource<LicenseManagementData> | null>(null);
  resultRef.current = result;
  useEffect(() => startResourceRead(readIdentity, signal => getLicenseManagement(licenseId, page, undefined, signal), value => { resultRef.current = value; setResult(value); }, onUnauthorized, { previous: resultRef.current }), [readIdentity, retry, licenseId, page, onUnauthorized]);
  const current = result?.identity === readIdentity ? result : null;
  const data = current?.data;
  if (!current || (current.loading && !data)) return <Card aria-busy="true"><CardContent className="flex items-center gap-2 p-5 text-sm text-[var(--text-muted)]" role="status"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading lease details…</CardContent></Card>;
  if (current.error && !data) return <Card className="state-callout"><CardHeader><CardTitle>Lease details</CardTitle></CardHeader><CardContent><p role="alert" className="text-sm">{current.error}</p><Button className="mt-4" variant="outline" size="sm" onClick={() => setRetry(number => number + 1)}>Retry lease details</Button></CardContent></Card>;
  const lease = data?.lease;
  const settings = data?.settings;
  return <section id="license-management" aria-label="License lease management" className="license-management-panel space-y-4">
    {current.refreshing && <p role="status" className="state-callout p-3 text-sm">Refreshing lease details. The last verified snapshot remains visible until the new read lands.</p>}
    {current.refreshError && <div role="alert" className="state-callout p-3 text-sm"><span>{current.refreshError}</span><Button className="ml-3" variant="outline" size="sm" disabled={current.loading} onClick={() => setRetry(number => number + 1)}>Retry lease details</Button></div>}
    {(current.partial || current.error) && <p role="status" className="state-callout p-3 text-sm">Some lease details are unavailable. NodeHub is showing only the records that were returned.</p>}
    <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Current lease" rows={[["Status", data?.isLeased == null ? "Not reported" : data.isLeased ? "Leased" : "Not leased"], ["Lease start", formatReportedDate(lease?.startAt)], ["Lease end", formatReportedDate(lease?.endAt)], ["Time remaining", lease?.endAt ? formatLeaseRemaining(lease.endAt) : "Not reported"], ["Reward share", lease && Number.isFinite(lease.sharePercentage) ? `${lease.sharePercentage.toFixed(2)}%` : "Not reported"], ["Reported uptime", formatUptime(reportedUptime)], ["Required uptime", lease && Number.isFinite(lease.minUptimePercentage) ? `${lease.minUptimePercentage.toFixed(2)}%` : "Not reported"], ["Uptime status", lease && Number.isFinite(lease.minUptimePercentage) ? formatUptimeCompliance(reportedUptime, lease.minUptimePercentage) : "No active requirement"]]} />
      <Facts title="Future lease defaults" rows={[["Marketplace", settings?.marketplaceOn == null ? "Not reported" : settings.marketplaceOn ? "Visible" : "Hidden"], ["Default duration", settings ? `${settings.leaseDefaultDurationMonths.toFixed(2)} months` : "Not reported"], ["Default reward share", settings ? `${settings.leaseDefaultSharePercentage.toFixed(2)}%` : "Not reported"], ["Default minimum uptime", settings ? `${settings.leaseDefaultMinUptimePercentage.toFixed(2)}%` : "Not reported"], ["Observed (UTC)", data ? formatTimestampUtc(data.observedAt) : "Not reported"]]} />
    </div>
    <ManagementActions licenseId={licenseId} page={page} isLeased={data?.isLeased} lease={lease ?? null} settings={settings ?? null} onUnauthorized={onUnauthorized} onChanged={() => setRetry(number => number + 1)} />
  </section>;
}
