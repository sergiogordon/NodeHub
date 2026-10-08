import { useEffect, useRef, useState, type ReactNode } from "react";
import { ACCOUNT_DISCLOSURE } from "../lib/account-disclosure.mjs";
import { Button } from "./ui/button";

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
  const reviewing = !status?.current || editing;
  return <>
    {reviewing ? <section className="state-callout p-5 sm:p-7 space-y-4" aria-labelledby="account-privacy-title">
      <h2 id="account-privacy-title" className="text-xl font-semibold">{status?.current ? "NodeHub privacy choices" : "Review NodeHub terms and privacy"}</h2>
      <p className="text-sm leading-6">{status?.current ? "Your terms and privacy choice is saved for this account and signed-in user. You can change Google OCR permission below." : "This account needs an explicit choice for the updated terms and privacy policy. Your wallet sign-in and earlier upload permissions do not count as acceptance. Your choice is saved for this account and signed-in user."}</p>
      <p className="text-sm"><a className="underline" href="/terms" target="_blank" rel="noreferrer">Terms &amp; conditions</a>{" · "}<a className="underline" href="/privacy#google-ocr" target="_blank" rel="noreferrer">Privacy policy</a></p>
      <h3 className="font-semibold">Google OCR for private uploads</h3>
      <p className="text-sm leading-6">{status?.googleText ?? ACCOUNT_DISCLOSURE.googleText}</p>
      <p className="text-sm"><a className="underline" href="https://cloud.google.com/vision/docs/data-usage" target="_blank" rel="noreferrer">Google data handling</a></p>
      <p className="text-xs text-[var(--text-muted)]">Versions: {status?.termsVersion ?? ACCOUNT_DISCLOSURE.termsVersion} · {status?.privacyVersion ?? ACCOUNT_DISCLOSURE.privacyVersion} · {status?.googleVersion ?? ACCOUNT_DISCLOSURE.googleVersion}</p>
      {error && <p role="alert" className="text-sm">Your choice could not be confirmed. Refresh privacy status and try again. ({error})</p>}
      <div className="flex flex-wrap gap-3">
        <Button disabled={busy || !status} onClick={() => void choose("accept_google")}>Accept terms and allow Google OCR</Button>
        <Button variant="outline" disabled={busy || !status} onClick={() => void choose("decline_google")}>Accept terms without Google OCR</Button>
        {status?.current && status.googleAccepted && <Button variant="outline" disabled={busy} onClick={() => void choose("revoke_google")}>Withdraw Google OCR permission</Button>}
        {status?.current && <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Close privacy choices</Button>}
        {!status && <Button variant="outline" onClick={() => window.location.reload()}>Retry privacy status</Button>}
      </div>
    </section> : <>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]"><span>{status.googleAccepted ? "Google OCR privacy acceptance saved" : "Google OCR permission declined or withdrawn"}</span><Button size="sm" variant="ghost" onClick={() => window.dispatchEvent(new Event("nodehub-privacy-choices"))}>Privacy choices</Button></div>
    </>}
    {status?.current ? children : null}
  </>;
}
