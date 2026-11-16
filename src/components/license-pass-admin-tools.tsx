import { useEffect, useRef, useState } from "react";
import { maskIdentifier } from "../lib/license-display";
import { LicensePassApiError, type LicensePassLeaseTerms } from "../lib/license-pass-api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

async function post(path: string, body: object, signal: AbortSignal) {
  const response = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body), signal });
  if (response.status === 401) throw new LicensePassApiError("SIGN_IN_REQUIRED", 401);
  const result = await response.json();
  if (!response.ok) throw new LicensePassApiError("ADMIN_TOOLS_FAILED", response.status);
  if (result?.version !== 1 || typeof result.status !== "string") throw new Error("Invalid response");
  return result;
}

export function LicensePassAdminTools({ licenseId, alias, reservationId, defaults, onUnauthorized }: { licenseId: string; alias: string | null; reservationId?: string; defaults: LicensePassLeaseTerms; onUnauthorized?: () => void }) {
  const [draft, setDraft] = useState(alias ?? "");
  const [currentAlias, setCurrentAlias] = useState(alias ?? "");
  const [terms, setTerms] = useState(defaults);
  const [preview, setPreview] = useState<{ previewId: string; terms: LicensePassLeaseTerms } | null>(null);
  const [checked, setChecked] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: "alias" | "preview" | "confirm") {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setMessage("");
    try {
      const body = action === "alias" ? { licenseId, alias: draft.trim() } : action === "preview" ? { reservationId, terms } : { previewId: preview?.previewId, confirm: true };
      const result = await post(`/api/license-pass/admin/${action === "alias" ? "alias" : `terms/${action}`}`, body, controller.signal);
      if (controller.signal.aborted) return;
      if (action === "alias") {
        if ((result.status === "confirmed" || result.status === "unchanged") && result.alias === draft.trim()) { setCurrentAlias(result.alias); setMessage("Alias confirmed by the current list row."); }
        else if (result.status === "unconfirmed") { setUncertain(true); setMessage("The alias change could not be confirmed. Refresh the list and check the current alias before trying again."); }
        else setMessage("The alias change was refused. Refresh and try again later.");
      } else if (action === "preview") {
        if (result.status === "preview" && typeof result.previewId === "string" && result.terms) { setPreview({ previewId: result.previewId, terms: result.terms }); setChecked(false); }
        else setMessage("The terms preview is unavailable. Check the values and try again.");
      } else if (result.status === "reissued") { setMessage("Reissue completed; delivery is pending owner approval."); setPreview(null); }
      else if (result.status === "unknown_retry" || result.status === "unconfirmed") { setUncertain(true); setMessage("The outcome is unknown. Retry this same review to recover; it is not proof of success."); }
      else setMessage("The reissue was not confirmed. You may retry this same review.");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof LicensePassApiError && error.status === 401) onUnauthorized?.();
      if (action !== "preview") setUncertain(true);
      setMessage(action === "confirm" ? "The outcome is unknown. Retry this same review to recover; it is not proof of success." : action === "alias" ? "The alias outcome is unknown. Refresh the list and check it before trying again." : "The preview could not be loaded. Try again.");
    } finally { if (!controller.signal.aborted) setBusy(false); if (pending.current === controller) pending.current = null; }
  }
  return <details className="license-pass-settings-drawer"><summary className="license-pass-settings-summary">Admin tools · {maskIdentifier(licenseId, true, 8, 6)}</summary><div className="license-pass-settings-body space-y-4">
    <label className="license-pass-field"><span className="ui-label">Alias</span><Input value={draft} maxLength={24} disabled={busy || uncertain || !!preview} onChange={event => setDraft(event.target.value)} /><span className="panel-note">{draft.length}/24 · Leave blank to clear.</span></label>
    <Button size="sm" disabled={busy || uncertain || !!preview || draft.trim() === currentAlias} onClick={() => void run("alias")}>Save alias</Button>
    {reservationId && <div className="space-y-3"><h4 className="text-sm font-semibold">Change issued terms</h4>{!preview ? <><div className="license-pass-term-inputs">{([ ["sharePercentage", "UNO share %", 0, 100], ["durationMonths", "Duration in months", 1, 12], ["minUptimePercentage", "Minimum uptime %", 0, 100] ] as const).map(([key, label, min, max]) => <label className="license-pass-field" key={key}><span className="ui-label">{label}</span><Input type="number" min={min} max={max} step={1} value={terms[key]} disabled={busy || uncertain} onChange={event => setTerms({ ...terms, [key]: Number(event.target.value) })} /></label>)}</div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={terms.marketplaceOn} disabled={busy || uncertain} onChange={event => setTerms({ ...terms, marketplaceOn: event.target.checked })} />Marketplace visible</label><Button size="sm" variant="outline" disabled={busy || uncertain} onClick={() => void run("preview")}>Review terms</Button></> : <div role="region" aria-label="Review terms change" className="space-y-3"><p className="state-callout p-3 text-sm">Reissue creates a new code and a new window of at most 12 months from now, unbinds the device, and requires a new claim.</p><p className="panel-note">UNO {preview.terms.sharePercentage}% · {preview.terms.durationMonths} months · {preview.terms.minUptimePercentage}% minimum uptime · Marketplace {preview.terms.marketplaceOn ? "visible" : "hidden"}</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} />I confirm this reissue and its effects.</label><div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy || !checked} onClick={() => void run("confirm")}>{busy ? "Working…" : uncertain ? "Retry same review" : "Confirm reissue"}</Button>{!uncertain && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreview(null)}>Back</Button>}</div></div>}</div>}
    <p className="panel-note">Extensions are review-only; no extension is submitted here. Settings saves are future defaults only and do not change an existing lease.</p>{message && <p role="status" className="state-callout p-3 text-sm">{message}</p>}
  </div></details>;
}
