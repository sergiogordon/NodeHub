import { useEffect, useRef, useState } from "react";
import { AliasError, aliasErrorMessage, previewAlias, confirmAlias, checkAlias, type AliasPreview } from "../lib/license-alias";
import { maskIdentifier } from "../lib/license-display";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { formatTimestampUtc } from "../lib/reward-format";

type AliasEditorMode = "inline" | "panel";

export function LicenseAliasEditor({ licenseId, currentAlias, page, onSaved, onUnauthorized, mode = "panel" }: { licenseId: string; currentAlias: string; page: number; onSaved: (alias: string) => void; onUnauthorized: () => void; mode?: AliasEditorMode }) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState(currentAlias);
  const [preview, setPreview] = useState<AliasPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const editButtonHost = useRef<HTMLSpanElement | null>(null);
  const aliasInput = useRef<HTMLInputElement | null>(null);
  const wasOpened = useRef(opened);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (opened) aliasInput.current?.focus();
    else if (wasOpened.current) editButtonHost.current?.querySelector<HTMLButtonElement>("button")?.focus();
    wasOpened.current = opened;
  }, [opened]);
  useEffect(() => {
    if (!opened) setDraft(currentAlias);
  }, [currentAlias, opened]);

  async function run(action: "preview" | "confirm" | "status") {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("");
    const confirmation = preview;
    if (action === "confirm") setPreview(null);
    try {
      if (action === "preview") {
        const value = await previewAlias(licenseId, page, draft, controller.signal);
        if (!controller.signal.aborted) {
          setPreview(value);
          setConfirmed(false);
        }
      } else {
        if (action === "confirm" && !confirmation) return;
        const value = action === "confirm"
          ? await confirmAlias(confirmation!.confirmationId, controller.signal)
          : await checkAlias(licenseId, page, controller.signal);
        if (controller.signal.aborted) return;
        if (value.licenseId !== licenseId) throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
        if ((value.state === "verified" || value.state === "current") && typeof value.alias === "string") {
          onSaved(value.alias);
          setDraft(value.alias);
          setUncertain(false);
          setMessage(value.state === "verified" ? "Alias saved and verified with Unetwork." : "Current alias checked with Unetwork: " + (value.alias || "Unnamed License"));
        } else {
          setUncertain(true);
          setMessage("The change could not be confirmed. It may have been applied. Check the current alias before making another change.");
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(aliasErrorMessage(error instanceof AliasError ? error.code : "ALIAS_RESULT_UNKNOWN"));
      if (action === "confirm") setUncertain(true);
      if (error instanceof AliasError && error.status === 401) onUnauthorized();
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }

  const maskedPreviewId = maskIdentifier(preview?.licenseId ?? licenseId, true, 8, 6);
  const body = <>
    {preview ? <div className="license-alias-review" role="region" aria-label="Review alias change">
      <p className="panel-note">License <span className="font-mono">{maskedPreviewId}</span></p>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><dt className="metric-label">Current alias</dt><dd className="mt-1 font-medium">{preview.before || "Unnamed License"}</dd></div>
        <div><dt className="metric-label">New alias</dt><dd className="mt-1 font-medium">{preview.after || "Unnamed License (clear alias)"}</dd></div>
      </dl>
      <p className="panel-note mt-3">Review expires at {formatTimestampUtc(preview.expiresAt)} UTC.</p>
      {preview.liveAccepted ? <>
        <label className="mt-4 flex items-start gap-2 text-sm"><input aria-label="Confirm exact alias change" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>I confirm this exact alias change and understand that NodeHub will make one upstream request and verify the result.</span></label>
        <Button className="mt-4" disabled={busy || !confirmed} onClick={() => void run("confirm")}>{busy ? "Saving and verifying…" : "Confirm alias change"}</Button>
      </> : <p role="note" className="mt-3 rounded-lg border border-[var(--border)] p-3 text-xs leading-5 text-[var(--text-muted)]"><strong className="font-medium text-[var(--text-strong)]">Live save unavailable.</strong> No change was sent because provider write authorization and readback are not verified.</p>}
      <Button className="ml-2 mt-4" disabled={busy} variant="ghost" onClick={() => { setPreview(null); setConfirmed(false); }}>Back to editing</Button>
    </div> : <>
      <label className="block text-sm font-medium" htmlFor="license-alias-input">New alias<input ref={aliasInput} id="license-alias-input" aria-label="New license alias" name="license-alias" autoComplete="off" spellCheck={false} className="ui-select mt-2 block min-h-11 w-full max-w-md px-3" maxLength={24} value={draft} disabled={busy || uncertain} onChange={event => { setDraft(event.target.value); setMessage(""); }} /></label>
      <p className="panel-note">{draft.length}/24 characters · leave blank to clear the alias</p>
      <div className="flex flex-wrap gap-2">{uncertain ? <Button variant="outline" disabled={busy} onClick={() => void run("status")}>Check current alias</Button> : <Button disabled={busy || draft.trim() === currentAlias} onClick={() => void run("preview")}>{busy ? "Checking…" : "Review alias change"}</Button>}<Button variant="ghost" disabled={busy} onClick={() => { setOpened(false); setPreview(null); setConfirmed(false); setMessage(""); }}>Cancel</Button></div>
    </>}
    {busy && <p role="status" className="text-sm text-[var(--text-muted)]">Waiting for Unetwork…</p>}
    {message && <p role={uncertain ? "alert" : "status"} className="rounded-lg border border-[var(--border)] p-3 text-sm">{message}</p>}
  </>;

  if (!opened) return <div className={mode === "inline" ? "license-alias-inline" : "flex flex-wrap items-center gap-2"}>
    {mode === "inline" && <span className="license-alias-inline-value">{currentAlias || "Unnamed License"}</span>}
    <span ref={editButtonHost}><Button variant="outline" size="sm" onClick={() => { setDraft(currentAlias); setOpened(true); }}>Edit alias</Button></span>
    {mode === "panel" && <Badge variant="muted">Guarded</Badge>}
  </div>;

  if (mode === "inline") return <div className="license-alias-inline license-alias-inline-open" role="group" aria-label="Edit license alias">
    <div className="license-alias-inline-heading"><span className="metric-label">Edit alias</span><Badge variant="muted">Guarded</Badge></div>
    {body}
  </div>;

  return <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>Edit license alias</CardTitle><Badge variant="muted">Guarded</Badge></div></CardHeader><CardContent className="space-y-4">
    <p className="panel-note">Rename this license. NodeHub shows a before/after review, makes one upstream request only after your explicit confirmation, and verifies the new alias with a fresh account read. No lease, reward, or wallet permission is changed by this editor.</p>
    {body}
  </CardContent></Card>;
}
