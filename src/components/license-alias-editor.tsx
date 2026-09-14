import { useEffect, useRef, useState } from "react";
import { AliasError, aliasErrorMessage, previewAlias, confirmAlias, checkAlias, type AliasPreview } from "../lib/license-alias";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { formatTimestampUtc } from "../lib/reward-format";

export function LicenseAliasEditor({ licenseId, currentAlias, page, onSaved, onUnauthorized }: { licenseId: string; currentAlias: string; page: number; onSaved: (alias: string) => void; onUnauthorized: () => void }) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState(currentAlias);
  const [preview, setPreview] = useState<AliasPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: "preview" | "confirm" | "status") {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setMessage("");
    const confirmation = preview;
    if (action === "confirm") setPreview(null);
    try {
      if (action === "preview") {
        const value = await previewAlias(licenseId, page, draft, controller.signal);
        if (!controller.signal.aborted) { setPreview(value); setConfirmed(false); }
      } else {
        if (action === "confirm" && !confirmation) return;
        const value = action === "confirm" ? await confirmAlias(confirmation!.confirmationId, controller.signal) : await checkAlias(licenseId, page, controller.signal);
        if (controller.signal.aborted) return;
        if (value.licenseId !== licenseId) throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
        if ((value.state === "verified" || value.state === "current") && typeof value.alias === "string") {
          onSaved(value.alias); setDraft(value.alias); setUncertain(false);
          setMessage(value.state === "verified" ? "Alias saved and verified with Unetwork." : "Current alias checked with Unetwork: " + (value.alias || "Unnamed License"));
        } else { setUncertain(true); setMessage("The change could not be confirmed. It may have been applied. Check the current alias before making another change."); }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(aliasErrorMessage(error instanceof AliasError ? error.code : "ALIAS_RESULT_UNKNOWN"));
      if (action === "confirm") setUncertain(true);
      if (error instanceof AliasError && error.status === 401) onUnauthorized();
    } finally { if (!controller.signal.aborted) setBusy(false); if (pending.current === controller) pending.current = null; }
  }
  if (!opened) return <div className="flex flex-wrap items-center gap-2"><Button variant="outline" size="sm" onClick={() => { setDraft(currentAlias); setOpened(true); }}>Edit alias</Button><Badge variant="muted">Review only</Badge></div>;
  return <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>Edit license alias</CardTitle><Badge variant="muted">Review only</Badge></div></CardHeader><CardContent className="space-y-4">
    <p className="panel-note">Review a proposed alias for this license. NodeHub will show a final confirmation only when the provider write contract is explicitly accepted; no lease, reward, or wallet permission changes are made by this editor.</p>
    {preview ? <div className="metric-inset rounded-xl border border-[var(--border)] p-4" role="region" aria-label="Review alias change"><p className="panel-note break-all">License {preview.licenseId}</p><dl className="mt-3 grid gap-3 sm:grid-cols-2"><div><dt className="metric-label">Current alias</dt><dd className="mt-1 font-medium">{preview.before || "Unnamed License"}</dd></div><div><dt className="metric-label">New alias</dt><dd className="mt-1 font-medium">{preview.after || "Unnamed License (clear alias)"}</dd></div></dl><p className="panel-note mt-3">Review expires at {formatTimestampUtc(preview.expiresAt)} UTC.</p>{preview.liveAccepted ? <><label className="mt-4 flex items-start gap-2 text-sm"><input aria-label="Confirm exact alias change" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>I confirm this exact alias change and understand that NodeHub will make one upstream request and verify the result.</span></label><Button className="mt-4" disabled={busy || !confirmed} onClick={() => void run("confirm")}>{busy ? "Saving and verifying…" : "Confirm alias change"}</Button></> : <><p className="mt-3 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]">Live saving is unavailable until Unetwork's write authorization and readback contract is verified. No change will be sent.</p><Button className="mt-4" disabled>Live save unavailable</Button></>}<Button className="ml-2 mt-4" disabled={busy} variant="ghost" onClick={() => { setPreview(null); setConfirmed(false); }}>Back to editing</Button></div>
      : <><label className="block text-sm font-medium">New alias<input aria-label="New license alias" name="license-alias" autoComplete="off" spellCheck={false} className="ui-select mt-2 block min-h-11 w-full max-w-md px-3" maxLength={24} value={draft} disabled={busy || uncertain} onChange={event => { setDraft(event.target.value); setMessage(""); }} /></label><p className="panel-note">{draft.length}/24 characters · leave blank to clear the alias</p><div className="flex flex-wrap gap-2">{uncertain ? <Button variant="outline" disabled={busy} onClick={() => run("status")}>Check current alias</Button> : <Button disabled={busy || draft.trim() === currentAlias} onClick={() => run("preview")}>{busy ? "Checking…" : "Review alias change"}</Button>}<Button variant="ghost" disabled={busy || uncertain} onClick={() => { setOpened(false); setPreview(null); setMessage(""); }}>Close</Button></div></>}
    {busy && <p role="status" className="text-sm text-[var(--text-muted)]">Waiting for Unetwork…</p>}
    {message && <p role="status" className="rounded-lg border border-[var(--border)] p-3 text-sm">{message}</p>}
  </CardContent></Card>;
}
