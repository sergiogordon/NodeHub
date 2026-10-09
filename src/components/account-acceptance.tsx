import { useEffect, useRef, useState, type ReactNode } from "react";
import { ACCOUNT_DISCLOSURE } from "../lib/account-disclosure.mjs";
import { Button } from "./ui/button";
import "./account-acceptance.css";

type Acceptance = typeof ACCOUNT_DISCLOSURE & { scope: string; revision: string | null; current: boolean; googleAccepted: boolean; decision: string | null; acceptedAt: string | null };
async function request(body?: unknown, signal?: AbortSignal): Promise<Acceptance> {
  const response = await fetch("/api/account/acceptance", { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  if (!response.ok || !value.ok || typeof value.data?.scope !== "string" || typeof value.data?.current !== "boolean" || typeof value.data?.googleAccepted !== "boolean") throw new Error(value.error?.code ?? "ACCOUNT_ACCEPTANCE_UNAVAILABLE");
  return value.data;
}

/** Mount with a key tied to the account + session; demo sessions bypass it.
 * All permission comes from the backend. No consent is kept in local storage. */
export function AccountAcceptance({ children, demo = false, onUnauthorized }: { children: ReactNode; demo?: boolean; onUnauthorized: () => void }) {
  const [status, setStatus] = useState<Acceptance | null>(null), [editing, setEditing] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null), trigger = useRef<HTMLElement>(null), wasEditing = useRef(false);
  useEffect(() => {
    if (editing) panel.current?.focus();
    else if (wasEditing.current) trigger.current?.querySelector("button")?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const mounted = useRef(false), operation = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mutating = useRef(false);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  useEffect(() => {
    mounted.current = true;
    if (demo) return () => { mounted.current = false; };
    const controller = new AbortController();
    const initial = ++generation.current;
    void request(undefined, controller.signal).then(value => { if (!controller.signal.aborted && initial === generation.current) setStatus(value); }).catch(cause => { if (!controller.signal.aborted && initial === generation.current) { setError(cause.message); if (cause.message === "SIGN_IN_REQUIRED") unauthorized.current(); } });
    const open = () => { if (mutating.current) return; const read = ++generation.current; setEditing(true); setError(""); void request(undefined, controller.signal).then(value => { if (!controller.signal.aborted && read === generation.current) setStatus(value); }).catch(cause => { if (!controller.signal.aborted && read === generation.current) setError(cause.message); }); };
    window.addEventListener("nodehub-privacy-choices", open);
    return () => { mounted.current = false; controller.abort(); operation.current?.abort(); window.removeEventListener("nodehub-privacy-choices", open); };
  }, [demo]);
  async function choose(action: string) {
    if (!status || mutating.current) return;
    mutating.current = true;
    ++generation.current;
    setBusy(true); setError("");
    const controller = new AbortController(); operation.current = controller;
    try {
      const value = await request({ scope: status.scope, revision: status.revision, mutationId: crypto.randomUUID(), action,
        termsVersion: status.termsVersion, privacyVersion: status.privacyVersion, googleVersion: status.googleVersion }, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      setStatus(value); setEditing(false);
      window.dispatchEvent(new Event("nodehub-privacy-updated"));
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      const code = cause instanceof Error ? cause.message : "ACCOUNT_ACCEPTANCE_UNAVAILABLE";
      setError(code);
      if (code === "SIGN_IN_REQUIRED") unauthorized.current();
      // Unknown outcomes and stale tabs must read back before another choice.
      try { const value = await request(undefined, controller.signal); if (mounted.current && !controller.signal.aborted) setStatus(value); } catch { /* keep the gate closed */ }
    } finally { mutating.current = false; if (mounted.current && !controller.signal.aborted) setBusy(false); }
  }
  if (demo) return children;
  return <>
    {children}
    {editing && <section ref={panel} tabIndex={-1} className="border border-[var(--border)] rounded-lg bg-[var(--surface)] p-5 sm:p-7 space-y-4 mt-5" aria-labelledby="account-privacy-title">
      <h2 id="account-privacy-title" className="text-xl font-semibold">NodeHub terms and privacy</h2>
      <p className="text-sm leading-6">Review the current terms and privacy policy before accepting them. Acceptance is saved for this account and signed-in user. Signing in does not accept them, and acceptance does not grant wallet access, provider credentials or spending approval.</p>
      <p className="text-sm"><a className="underline" href="/terms" target="_blank" rel="noreferrer">Terms &amp; conditions</a>{" · "}<a className="underline" href="/privacy#google-ocr" target="_blank" rel="noreferrer">Privacy policy</a></p>
      <h3 className="font-semibold">Private upload processing included in these documents</h3>
      <p className="text-sm leading-6">{status?.googleText ?? ACCOUNT_DISCLOSURE.googleText}</p>
      <p className="text-sm"><a className="underline" href="https://cloud.google.com/vision/docs/data-usage" target="_blank" rel="noreferrer">Google data handling</a></p>
      <p className="text-xs text-[var(--text-muted)]">Versions: {status?.termsVersion ?? ACCOUNT_DISCLOSURE.termsVersion} · {status?.privacyVersion ?? ACCOUNT_DISCLOSURE.privacyVersion} · {status?.googleVersion ?? ACCOUNT_DISCLOSURE.googleVersion}</p>
      {status?.current && <p className="text-sm">Current terms and privacy acceptance saved for this account.</p>}
      {status && ["declined", "revoked"].includes(status.decision ?? "") && <p className="text-sm">Your earlier Google OCR decline or withdrawal stays in effect when you accept updated terms.</p>}
      {error && <p role="alert" className="text-sm">Your choice could not be confirmed. Refresh privacy status and try again. ({error})</p>}
      <div className="flex flex-wrap gap-3">
        {!status?.current && <Button disabled={busy || !status} onClick={() => void choose("accept_terms")}>Accept terms and privacy</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Close terms and privacy</Button>
        {(!status || error) && <Button variant="outline" disabled={busy} onClick={() => window.dispatchEvent(new Event("nodehub-privacy-choices"))}>Refresh privacy status</Button>}
      </div>
      {status?.current && <details className="text-sm space-y-3"><summary className="cursor-pointer min-h-11 font-medium">Optional Google OCR controls</summary>
        <p className="text-sm leading-6">These controls change only future Google OCR dispatches. Native PDF extraction remains available. Withdrawal cannot recall content already sent.</p>
        {status.googleAccepted
          ? <Button variant="outline" disabled={busy} onClick={() => void choose("revoke_google")}>Withdraw Google OCR permission</Button>
          : <Button variant="outline" disabled={busy} onClick={() => void choose("accept_google")}>Restore Google OCR permission</Button>}
      </details>}
    </section>}
    <footer ref={trigger} className="account-privacy-footer"><Button size="sm" variant="ghost" onClick={() => window.dispatchEvent(new Event("nodehub-privacy-choices"))}>Terms and privacy</Button></footer>
  </>;
}
