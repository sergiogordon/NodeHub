import { useEffect, useRef, useState } from "react";
import { OwnerBetaStatusError, readOwnerBetaLunaStatus, changeOwnerBetaTesting, type OwnerBetaLunaStatus as Status } from "../lib/owner-beta-luna-status";
import { Button } from "./ui/button";

const usd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value);
const noop = () => {};

export function OwnerBetaLunaStatus({ onUnauthorized = noop }: { onUnauthorized?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState(false), [refresh, setRefresh] = useState(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(false); setStatus(null);
    void readOwnerBetaLunaStatus(controller.signal).then(value => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(true);
      if (cause instanceof OwnerBetaStatusError && cause.status === 401) unauthorized.current();
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);
  const [changing, setChanging] = useState(false), [controlError, setControlError] = useState(false);
  const change = async (paused: boolean) => {
    if (!status || changing) return;
    setChanging(true); setControlError(false);
    try {
      const testing = await changeOwnerBetaTesting(paused, status.testing.revision, crypto.randomUUID());
      setStatus(current => current ? { ...current, testing } : null);
    } catch (cause) {
      setControlError(true); setRefresh(value => value + 1);
      if (cause instanceof OwnerBetaStatusError && cause.status === 401) unauthorized.current();
    } finally { setChanging(false); }
  };
  return <section className="space-y-4" aria-labelledby="owner-beta-luna-title" aria-busy={loading}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h3 id="owner-beta-luna-title" className="font-semibold">Shared reply allowance</h3><p className="panel-note mt-1">Owner beta uses your existing account settings and cumulative reply reservations.</p></div>
      <Button variant="outline" size="sm" disabled={loading || changing} onClick={() => setRefresh(value => value + 1)}>Refresh status</Button>
    </div>
    {loading && <p className="panel-note" role="status">Checking account reply status…</p>}
    {error && <p className="state-callout p-4 text-sm" role="alert">Account reply status could not be verified. Refresh to check the key, allowance and knowledge connection.</p>}
    {status && <>
      <div className="space-y-3 border-b border-[var(--border-soft)] pb-4">
        <h4 className="font-semibold">Manual beta testing</h4>
        <p className="panel-note">New beta replies and Community generation use only the last 72 hours of conversation. Renewed matching consent and coordinated activation are required; existing 48-hour account consent does not authorize this scope. Published knowledge and older contact safety history are retained.</p>
        <p className="text-sm" role="status">{status.testing.paused ? "Beta drafting is paused." : `Testing enabled until ${new Date(status.testing.expiresAt!).toLocaleString()}. Refresh to check the current state.`}</p>
        <Button variant="outline" size="sm" disabled={loading || changing} onClick={() => void change(!status.testing.paused)}>{changing ? "Updating…" : status.testing.paused ? "Start 1-hour test session" : "Pause beta drafting"}</Button>
        <p className="panel-note">Pausing blocks new drafts and further model calls. A request already sent to the provider cannot be recalled. Existing reservations remain counted; saved drafts and settings are retained. Production scheduling continues unchanged.</p>
      </div>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <div><dt className="panel-note">Suggested replies</dt><dd className="mt-1 font-medium">{status.enabled ? "Enabled in account settings" : "Disabled in account settings"}</dd></div>
        <div><dt className="panel-note">Existing key</dt><dd className="mt-1 font-medium">{status.keyConfigured ? "Configured" : "Not configured"}</dd></div>
        <div><dt className="panel-note">Cumulative reservations</dt><dd className="mt-1 font-medium">{status.remainingRuns} of {status.terms.maxRuns} remaining · {status.usedRuns} used</dd></div>
        <div><dt className="panel-note">Limits</dt><dd className="mt-1 font-medium">{usd(status.terms.totalReservationUsd)} total · {usd(status.terms.reservedUsdPerRun)} per run · up to {status.terms.maxDailyRuns} runs per day</dd></div>
        <div><dt className="panel-note">Account knowledge</dt><dd className="mt-1">{status.canonicalKnowledgeRevision === null ? "No revision reported" : "Revision reported"}</dd></div>
        <div><dt className="panel-note">Private beta knowledge</dt><dd className="mt-1">{status.privateBetaKnowledgeRevision === null ? "No revision reported" : "Revision reported"}</dd></div>
        <div><dt className="panel-note">Scheduler connection</dt><dd className="mt-1">{status.schedulerConnected ? "Connected; execution is not confirmed by this status" : "Not connected"}</dd></div>
      </dl>
      <p className="panel-note">The total includes prior account reservations. There is no automatic refill. Reservations are an allowance limit, not measured provider charges. Reply generation still requires current authorization and available capacity.</p>
      {status.remainingRuns === 0 && <p className="state-callout p-4 text-sm" role="status">The cumulative reply allowance is exhausted.</p>}
      <details className="text-sm"><summary className="cursor-pointer font-medium">Reported revisions</summary><dl className="mt-3 space-y-3">
        {([["Account settings", status.settingsRevision], ["Account knowledge", status.canonicalKnowledgeRevision], ["Private beta knowledge", status.privateBetaKnowledgeRevision]] as const).map(([label, value]) => <div key={label}><dt className="panel-note">{label}</dt><dd className="break-all">{value ?? "No revision reported"}</dd></div>)}
      </dl></details>
    </>}
    {controlError && <p className="state-callout p-4 text-sm" role="alert">The change could not be confirmed. Check the refreshed state before trying again.</p>}
  </section>;
}
