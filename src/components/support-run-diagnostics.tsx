import { useEffect, useId, useRef, useState } from "react";
import { currentSupportRunDiagnostics, readSupportRunDiagnostics, type SupportRunDiagnostic } from "../lib/support-run-diagnostics";
import type { SupportRun } from "../lib/bff-client";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function SupportRunDiagnostics({ run, licenseId, conversationRef }: { run: SupportRun | null; licenseId: string; conversationRef: string }) {
  const inputId = useId();
  const [runId, setRunId] = useState("");
  const [loaded, setLoaded] = useState<{ runId: string; calls: SupportRunDiagnostic[] } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const diagnostics = loaded ?? currentSupportRunDiagnostics(run);
  const load = async () => {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(""); setLoaded(null);
    try { const result = await readSupportRunDiagnostics(runId.trim(), { licenseId, conversationRef }, controller.signal); if (!controller.signal.aborted) setLoaded(result); }
    catch { if (!controller.signal.aborted) setError("Could not read this run for the current conversation. Check the run ID and your connection."); }
    finally { if (!controller.signal.aborted) { pending.current = null; setBusy(false); } }
  };
  return <details className="message-optional-details">
    <summary>AI suggested replies diagnostics</summary>
    <p className="panel-note">Read an existing run without generating a reply or using the model budget.</p>
    {diagnostics && <div role="status" className="break-words">
      <p className="panel-note">Run ID: {diagnostics.runId}</p>
      {diagnostics.calls.length ? diagnostics.calls.map((call, index) => <p className="panel-note" key={index}>Phase: {call.phase} · Validation: {call.validationFailure} · Response: {call.responseStatus} · Incomplete reason: {call.incompleteReason}</p>) : <p className="panel-note">No provider diagnostic metadata was recorded for this run.</p>}
    </div>}
    <label className="text-sm" htmlFor={inputId}>Existing run ID</label>
    <Input id={inputId} value={runId} maxLength={96} autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setRunId(event.target.value)} />
    <Button type="button" variant="outline" size="sm" disabled={busy || !runId.trim()} onClick={() => void load()}>{busy ? "Reading run…" : "Read diagnostics"}</Button>
    {error && <p role="alert">{error}</p>}
  </details>;
}
