import { useState } from "react";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";

type TriageItem = { id: string; subject: string; result: "drafts_ready" | "needs_you" | "waiting" | "not_evaluated"; summary: string };
type TriageRun = {
  id: string; kind: "manual" | "scheduled"; scheduledFor: string | null; finishedAt: string;
  status: "completed" | "partial" | "failed" | "paused"; coverage: "complete" | "partial" | "unavailable";
  reason: string | null; retryCount: number; evaluatedCount: number; totalCount: number; items: TriageItem[];
};
export type BetaTriageState = {
  version: 1; mode: "synthetic"; connection: { status: "disconnected" | "connected" | "expired"; expiresAt: string | null };
  schedule: { enabled: boolean; nextDueAt: string | null }; clockOffsetMs: number; lastClockAt: string | null;
  runSequence: number; runs: TriageRun[];
};

function utc(value: string | null) {
  return value ? new Date(value).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " UTC" : "Not scheduled";
}
const itemLabels = { drafts_ready: "Draft ready for review", needs_you: "Owner review needed", waiting: "No reply needed", not_evaluated: "Not evaluated" };

export function BetaTriageTest({ state, onAction, busy }: { state: BetaTriageState; onAction: (command: Record<string, unknown>) => Promise<void>; busy: boolean }) {
  const [scenario, setScenario] = useState("complete");
  const [error, setError] = useState<string | null>(null);
  const connected = state.connection.status === "connected";
  const latest = state.runs.at(-1);
  const due = state.schedule.enabled && state.schedule.nextDueAt !== null && state.lastClockAt !== null && Date.parse(state.schedule.nextDueAt) <= Date.parse(state.lastClockAt);
  const canRetry = connected && latest && latest.status !== "completed" && latest.retryCount < 3;
  async function act(command: Record<string, unknown>) {
    setError(null);
    try { await onAction(command); } catch (cause) { setError(cause instanceof Error ? cause.message : "Test action failed. Reload the test state and try again."); }
  }
  return <section aria-labelledby="beta-triage-title" className="space-y-4 text-[var(--text)]">
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2"><h2 id="beta-triage-title" className="text-lg font-semibold text-[var(--text-strong)]">Scheduled triage test</h2><Badge variant="info">Synthetic inbox</Badge></div>
      <p className="text-sm">Reconnect a test owner, opt into two daily test slots, then execute a due run. Only three fixed test conversations are used. Your real provider connection and inbox stay unchanged.</p>
      <p className="text-sm text-[var(--text-muted)]">No cron, queues, messages, AI calls or provider permissions. Advancing this clock changes only this test workflow.</p>
    </div>
    <div className="space-y-3 border-y border-[var(--border)] py-4">
      <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">Test connection</strong><Badge variant={connected ? "success" : "warning"}>{state.connection.status}</Badge>{connected && <span className="text-sm">Expires {utc(state.connection.expiresAt)}</span>}</div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void act({ action: "reconnect" })}>{connected ? "Renew test connection" : "Reconnect test owner"}</Button>
        <Button variant="outline" disabled={busy || !connected} onClick={() => void act({ action: "expire" })}>Simulate expiry</Button>
        <Button variant="outline" disabled={busy || state.connection.status === "disconnected"} onClick={() => void act({ action: "disconnect" })}>Disconnect test owner</Button>
      </div>
    </div>
    <div className="space-y-3">
      <h3 className="font-medium text-[var(--text-strong)]">Test schedule · 08:00 and 20:00 UTC</h3>
      <p className="text-sm">{state.schedule.enabled ? "Test schedule enabled. Next due: " + utc(state.schedule.nextDueAt) : "Test schedule is off. Reconnect before opting in."} Slots execute only when you press the run button.</p>
      <p className="text-sm text-[var(--text-muted)]">Test clock: {state.lastClockAt ? utc(state.lastClockAt) : "Starts with your first action"} · advanced {state.clockOffsetMs / 3_600_000} hours (maximum 168).</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy || (!state.schedule.enabled && !connected)} onClick={() => void act({ action: "schedule", enabled: !state.schedule.enabled })}>{state.schedule.enabled ? "Turn test schedule off" : "Opt into test schedule"}</Button>
        <Button variant="outline" disabled={busy || state.clockOffsetMs + 12 * 3_600_000 > 168 * 3_600_000} onClick={() => void act({ action: "advance_clock", hours: 12 })}>Advance test clock 12 hours</Button>
      </div>
    </div>
    <div className="space-y-3 border-t border-[var(--border)] pt-4">
      <label className="flex flex-wrap items-center gap-2 text-sm"><span>Test discovery outcome</span><select aria-label="Test triage discovery outcome" value={scenario} disabled={busy} onChange={event => setScenario(event.target.value)} className="min-h-11 max-w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2"><option value="complete">Complete coverage</option><option value="partial">Incomplete coverage</option><option value="failure">Discovery failure</option></select></label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !due} onClick={() => void act({ action: "run_due", scenario })}>Execute due test slot</Button>
        <Button variant="outline" disabled={busy} onClick={() => void act({ action: "manual", scenario })}>Run manual test</Button>
        <Button variant="outline" disabled={busy || !canRetry} onClick={() => latest && void act({ action: "retry", runId: latest.id, scenario })}>Retry latest test run</Button>
      </div>
      <p className="text-sm text-[var(--text-muted)]">Disconnected runs pause without evaluating messages. A due slot is consumed once; reconnect and explicitly retry a paused, failed or partial run. Retries are limited to three.</p>
    </div>
    {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
    <div aria-live="polite" className="space-y-3">
      {!latest ? <p className="text-sm text-[var(--text-muted)]">No test run yet.</p> : <>
        <div className="flex flex-wrap items-center gap-2"><h3 className="font-medium text-[var(--text-strong)]">Latest test run</h3><Badge variant={latest.status === "completed" ? "success" : "warning"}>{latest.status}</Badge></div>
        <p className="text-sm">{latest.kind === "scheduled" ? "Scheduled for " + utc(latest.scheduledFor) : "Manual test"} · {latest.evaluatedCount}/{latest.totalCount} synthetic conversations evaluated · {latest.coverage} coverage · {latest.retryCount}/3 retries</p>
        {latest.reason && <p className="text-sm text-[var(--text-muted)]">{latest.reason === "TEST_RECONNECT_REQUIRED" ? "Reconnect the test owner before retrying." : latest.reason === "TEST_DISCOVERY_FAILED" ? "Simulated discovery failed; no conversations were evaluated." : "One synthetic conversation was not evaluated. This run does not claim full inbox coverage."}</p>}
        <ul className="divide-y divide-[var(--border)]">{latest.items.map(item => <li key={item.id} className="space-y-1 py-3"><p className="font-medium text-[var(--text-strong)]">{item.subject}</p><p className="text-sm">{itemLabels[item.result]} · {item.summary}</p></li>)}</ul>
        <p className="text-sm text-[var(--text-muted)]">{state.runs.length} recent runs retained, maximum 24. No synthetic result is sent to a customer.</p>
      </>}
    </div>
  </section>;
}
