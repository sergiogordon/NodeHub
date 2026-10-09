import { useEffect, useRef, useState } from "react";
import { changeOwnerBetaSchedule, readOwnerBetaSchedule, OwnerBetaScheduleError, type OwnerBetaSchedule } from "../lib/owner-beta-luna-schedule";
import { useSettingsDirty } from "../lib/settings-navigation";
import { Button } from "./ui/button";

const noop = () => {};
export function OwnerBetaLunaSchedule({ onUnauthorized = noop }: { onUnauthorized?: () => void }) {
  const [schedule, setSchedule] = useState<OwnerBetaSchedule | null>(null);
  const [optIn, setOptIn] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const active = useRef<AbortController | null>(null), locked = useRef(false);
  const unauthorized = useRef(onUnauthorized); unauthorized.current = onUnauthorized;
  useSettingsDirty(optIn, busy);
  function failure(cause: unknown) {
    if (cause instanceof OwnerBetaScheduleError && cause.status === 401) {
      unauthorized.current(); return "Your session expired. Reconnect to check or change the schedule.";
    }
    return "The schedule change or status could not be confirmed. Refresh before trying again.";
  }
  async function load() {
    if (locked.current) return;
    locked.current = true;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setSchedule(null); setOptIn(false); setError("");
    try { const value = await readOwnerBetaSchedule(controller.signal); if (!controller.signal.aborted) setSchedule(value); }
    catch (cause) { if (!controller.signal.aborted) setError(failure(cause)); }
    finally { if (active.current === controller) locked.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  useEffect(() => {
    void load();
    return () => { active.current?.abort(); locked.current = false; };
    // The parent keys this component by account/session; refresh is explicit.
  }, []);
  async function change(enabled: boolean) {
    if (!schedule || locked.current || enabled && (!optIn || !schedule.executionAvailable)) return;
    locked.current = true;
    const previous = schedule;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setError(""); setOptIn(false); setSchedule(null);
    try {
      const value = await changeOwnerBetaSchedule(enabled, previous.revision, controller.signal);
      if (!controller.signal.aborted) {
        setSchedule(value);
        if (value.enabled !== enabled) setError("The latest schedule differs from your requested change. Review its current status before trying again.");
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(failure(cause));
      try { const value = await readOwnerBetaSchedule(controller.signal); if (!controller.signal.aborted) setSchedule(value); } catch { /* Unknown outcome stays unavailable until a verified read. */ }
    } finally { if (active.current === controller) locked.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  const next = schedule?.nextMessageRun ? new Intl.DateTimeFormat("en-US", { timeZone: schedule.scheduleTimezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(schedule.nextMessageRun)) : null;
  return <section className="space-y-3 border-t border-[var(--border-soft)] pt-4" aria-labelledby="owner-beta-schedule-title" aria-busy={busy}>
    <div className="flex flex-wrap items-start justify-between gap-3"><h3 id="owner-beta-schedule-title" className="font-semibold">Scheduled suggested replies</h3><Button variant="outline" size="sm" disabled={busy} onClick={() => void load()}>Refresh schedule</Button></div>
    <p className="panel-note">Prepare suggested reply drafts at 8 AM and 8 PM Central time (America/Chicago). You review and send every reply; this schedule does not send customer messages. Drafts use the shared account allowance.</p>
    {busy && <p role="status" className="panel-note">Checking schedule…</p>}
    {error && <p role="alert" className="state-callout p-3 text-sm">{error}</p>}
    {schedule && <>
      <p role="status" className="text-sm font-medium">{schedule.enabled ? "Schedule enabled" : "Schedule disabled"}{!schedule.executionAvailable ? " · execution unavailable" : ""}</p>
      {!schedule.executionAvailable && <p className="panel-note">Scheduled drafting is currently unavailable. Refresh after reconnecting or resolving the account restriction.{schedule.executionGateCode ? ` Reported reason: ${schedule.executionGateCode}.` : " No reason was reported."}</p>}
      <p className="panel-note">{schedule.enabled && schedule.executionAvailable ? next ? `Next scheduled check: ${next} Central time. A draft is not guaranteed.` : "Next scheduled check has not been reported." : "No runnable next check is confirmed."}</p>
      {schedule.enabled ? <Button variant="outline" disabled={busy} onClick={() => void change(false)}>Disable scheduled drafts</Button> : <>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={busy || !schedule.executionAvailable} checked={optIn} onChange={event => setOptIn(event.target.checked)} /><span>I enable twice-daily suggested reply drafts within my existing shared allowance.</span></label>
        <Button disabled={busy || !schedule.executionAvailable || !optIn} onClick={() => void change(true)}>Enable scheduled drafts</Button>
      </>}
    </>}
    <p className="panel-note"><a className="underline" href="/terms" target="_blank" rel="noreferrer">Terms and conditions</a></p>
  </section>;
}
