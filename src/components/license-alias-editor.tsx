import { useEffect, useRef, useState } from "react";
import { AliasError, aliasErrorMessage, previewAlias, confirmAlias, checkAlias, type AliasPreview } from "../lib/license-alias";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

export function LicenseAliasEditor({ licenseId, currentAlias, page, onSaved, onUnauthorized }: { licenseId: string; currentAlias: string; page: number; onSaved: (alias: string) => void; onUnauthorized: () => void }) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState(currentAlias);
  const [preview, setPreview] = useState<AliasPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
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
        if (!controller.signal.aborted) setPreview(value);
      } else {
        if (action === "confirm" && !confirmation) return;
        const value = action === "confirm" ? await confirmAlias(confirmation!.confirmationId, controller.signal) : await checkAlias(licenseId, page, controller.signal);
        if (controller.signal.aborted) return;
        if (value.licenseId !== licenseId) throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
        if ((value.state === "verified" || value.state === "current") && typeof value.alias === "string") {
          onSaved(value.alias); setDraft(value.alias); setUncertain(false);
          setMessage(value.state === "verified" ? "Alias saved and verified with Unetwork." : "Current alias checked with Unetwork: " + (value.alias || "Unnamed license"));
        } else { setUncertain(true); setMessage("The change could not be confirmed. It may have been applied. Check the current alias before making another change."); }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(aliasErrorMessage(error instanceof AliasError ? error.code : "ALIAS_RESULT_UNKNOWN"));
      if (action === "confirm") setUncertain(true);
      if (error instanceof AliasError && error.status === 401) onUnauthorized();
    } finally { if (!controller.signal.aborted) setBusy(false); if (pending.current === controller) pending.current = null; }
  }
  if (!opened) return <Button variant="outline" size="sm" onClick={() => { setDraft(currentAlias); setOpened(true); }}>Edit alias</Button>;
  return <Card><CardHeader><CardTitle>Edit license alias</CardTitle></CardHeader><CardContent className="space-y-4">
    <p className="text-xs text-slate-600">Updates this license’s alias in Unetwork. Does not change its lease, rewards, or wallet permissions.</p>
    {preview ? <div className="rounded-xl border border-slate-200 p-4" role="region" aria-label="Confirm alias change"><p className="text-xs text-slate-600 break-all">License {preview.licenseId}</p><dl className="mt-3 grid gap-3 sm:grid-cols-2"><div><dt className="text-xs text-slate-500">Current alias</dt><dd className="mt-1 font-medium">{preview.before || "Unnamed license"}</dd></div><div><dt className="text-xs text-slate-500">New alias</dt><dd className="mt-1 font-medium">{preview.after || "Unnamed license (clear alias)"}</dd></div></dl><p className="mt-3 text-xs text-slate-500">Confirmation expires at {new Date(preview.expiresAt).toLocaleTimeString()}.</p><div className="mt-4 flex gap-2"><Button disabled={busy} onClick={() => run("confirm")}>Confirm alias change</Button><Button disabled={busy} variant="ghost" onClick={() => setPreview(null)}>Back to editing</Button></div></div>
      : <><label className="block text-sm font-medium">New alias<input aria-label="New license alias" className="mt-2 block min-h-11 w-full max-w-md rounded-lg border border-slate-200 bg-white px-3 text-slate-900" maxLength={24} value={draft} disabled={busy || uncertain} onChange={event => { setDraft(event.target.value); setMessage(""); }} /></label><p className="text-xs text-slate-500">{draft.length}/24 characters · leave blank to clear the alias</p><div className="flex flex-wrap gap-2">{uncertain ? <Button variant="outline" disabled={busy} onClick={() => run("status")}>Check current alias</Button> : <Button disabled={busy || draft.trim() === currentAlias} onClick={() => run("preview")}>{busy ? "Checking…" : "Review alias change"}</Button>}<Button variant="ghost" disabled={busy || uncertain} onClick={() => { setOpened(false); setPreview(null); setMessage(""); }}>Close</Button></div></>}
    {busy && <p role="status" className="text-sm text-slate-600">Waiting for Unetwork…</p>}
    {message && <p role="status" className="rounded-lg border border-slate-200 p-3 text-sm">{message}</p>}
  </CardContent></Card>;
}
