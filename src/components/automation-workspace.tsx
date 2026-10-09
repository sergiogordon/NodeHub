import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Clock3, RefreshCw, RotateCcw, Save } from "lucide-react";
import {
  getAutomationStatus,
  retryAutomationRun,
  saveAutomationPreferences,
  startAutomationRun,
  type AutomationPreferences,
  type AutomationRun,
  type AutomationStatus,
} from "../lib/bff-client";
import { useSettingsDirty } from "../lib/settings-navigation";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import "./automation-workspace.css";

type PreferencesDraft = {
  rewardReviewEnabled: boolean;
  messageTriageEnabled: boolean;
  uptimePercent: string;
  rewardUsd: string;
};

function draftFromPreferences(value: AutomationPreferences): PreferencesDraft {
  return {
    rewardReviewEnabled: value.rewardReviewEnabled,
    messageTriageEnabled: value.messageTriageEnabled,
    uptimePercent: (value.uptimeThresholdBasisPoints / 100).toFixed(2).replace(/\.?0+$/, ""),
    rewardUsd: (BigInt(value.rewardThresholdMicros) < 0n ? -BigInt(value.rewardThresholdMicros) : BigInt(value.rewardThresholdMicros))
      .toString().padStart(7, "0").replace(/(\d+)(\d{6})$/, "$1.$2"),
  };
}

function parseUptimeBasisPoints(value: string): number | null {
  if (!/^(?:\d{1,2}|100)(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(basisPoints) && basisPoints <= 10000 ? basisPoints : null;
}

function parseRewardMicros(value: string): string | null {
  if (!/^\d{1,9}(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const micros = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
  return micros <= 999999999999999n ? micros.toString() : null;
}

function centralTime(value: string | null | undefined) {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Schedule unavailable";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

function runLabel(state: AutomationRun["state"]) {
  return state === "completed" ? "Completed" :
    state === "partial" ? "Partial" :
      state === "failed" ? "Failed" :
        state === "paused" ? "Paused" :
          state === "running" ? "Running" : "Queued";
}

function runSummary(run: AutomationRun) {
  if (run.kind === "reward_review") {
    const coverage = run.state === "paused" && run.errorCode === "RECONNECT_TO_CONTINUE"
      ? "Reconnect to continue"
      : run.state === "paused" && run.errorCode === "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED"
        ? "Provider record verification required"
        : run.evaluatedCount.toLocaleString() + " daily records evaluated · " + run.notEvaluatedCount.toLocaleString() + " not evaluated";
    if (run.uptimeThresholdBasisPoints == null || run.rewardThresholdMicros == null) return coverage;
    const amount = BigInt(run.rewardThresholdMicros).toString().padStart(7, "0");
    const reward = amount.slice(0, -6) + "." + amount.slice(-6);
    const uptime = (run.uptimeThresholdBasisPoints / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
    return coverage + " · basis: uptime > " + uptime + "% and owner earnings < $" + reward;
  }
  return run.state === "paused" && run.errorCode === "RECONNECT_TO_CONTINUE"
    ? "Reconnect to continue"
    : run.state === "completed"
      ? "Inbox triage completed"
      : run.errorCode || "Message triage needs review";
}

function canRetry(run: AutomationRun, status: AutomationStatus) {
  if (!["partial", "failed", "paused"].includes(run.state) || status.connectionStatus !== "connected") return false;
  return run.kind !== "reward_review" || status.providerSemanticsVerified;
}

export function AutomationWorkspace({ identity = "anonymous", demo = false }: { identity?: string; demo?: boolean }) {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [draft, setDraft] = useState<PreferencesDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  useSettingsDirty(dirty, busy);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const result = await getAutomationStatus(undefined, signal);
    setStatus(result);
    if (!dirtyRef.current) setDraft(draftFromPreferences(result.preferences));
    return result;
  }, []);

  useEffect(() => {
    if (demo) {
      setStatus(null);
      setDraft(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void refresh(controller.signal)
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Automation settings could not be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [demo, identity, refresh]);

  const currentDraft = draft ?? (status ? draftFromPreferences(status.preferences) : null);
  const executionAvailable = status?.executionAvailable === true;
  const uptimeBasisPoints = useMemo(() => parseUptimeBasisPoints(currentDraft?.uptimePercent ?? ""), [currentDraft?.uptimePercent]);
  const rewardMicros = useMemo(() => parseRewardMicros(currentDraft?.rewardUsd ?? ""), [currentDraft?.rewardUsd]);

  const updateDraft = (patch: Partial<PreferencesDraft>) => {
    if (!currentDraft || !executionAvailable) return;
    setDraft({ ...currentDraft, ...patch });
    dirtyRef.current = true;
    setDirty(true);
    setNotice(null);
  };

  const save = async () => {
    if (!currentDraft || !executionAvailable || uptimeBasisPoints === null || rewardMicros === null) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const preferences = await saveAutomationPreferences({
        rewardReviewEnabled: currentDraft.rewardReviewEnabled,
        messageTriageEnabled: currentDraft.messageTriageEnabled,
        uptimeThresholdBasisPoints: uptimeBasisPoints,
        rewardThresholdMicros: rewardMicros,
      });
      setStatus(previous => previous ? { ...previous, preferences } : previous);
      setDraft(draftFromPreferences(preferences));
      dirtyRef.current = false;
      setDirty(false);
      try {
        await refresh();
        setNotice("Automation preferences saved.");
      } catch {
        // The write already landed; keep its state and let Refresh recover the
        // next scheduled time without implying the preference save failed.
        setNotice("Automation preferences saved. Refresh to update the next run time.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Automation preferences could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (!status) return;
    setDraft(draftFromPreferences(status.preferences));
    dirtyRef.current = false;
    setDirty(false);
    setNotice(null);
    setError(null);
  };

  const runNow = async (kind: "reward_review" | "message_triage") => {
    if (!status || !executionAvailable || status.connectionStatus !== "connected" || kind === "reward_review" && !status.providerSemanticsVerified) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await startAutomationRun(kind);
      await refresh();
      setNotice(kind === "reward_review" ? "Reward review queued." : "Message triage queued.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The automation could not be started.");
    } finally {
      setBusy(false);
    }
  };

  const retry = async (run: AutomationRun) => {
    if (!status || !executionAvailable || !canRetry(run, status)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await retryAutomationRun(run.runId);
      await refresh();
      setNotice("Retry queued.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The run could not be retried.");
    } finally {
      setBusy(false);
    }
  };

  const recentRuns = status?.recentRuns.slice(0, 6) ?? [];
  const valid = uptimeBasisPoints !== null && rewardMicros !== null;
  const lastSuccessful = status?.lastSuccessfulRun;
  const providerPaused = status?.providerSemanticsVerified === false;
  const disconnected = status?.connectionStatus === "reconnect_required";

  if (demo) return <Card className="automation-workspace">
    <CardHeader className="automation-workspace-heading"><div><CardTitle>Scheduled automation</CardTitle><p className="panel-note mt-1">Account opt-ins and run status for the authenticated provider connection.</p></div></CardHeader>
    <CardContent className="automation-workspace-content">
      {status?.executionContext === "isolated-beta" && <div className="automation-callout automation-callout-warning" role="status"><AlertCircle size={16} aria-hidden="true" /><span><strong>Private beta scheduling is not connected.</strong> These are the stored preferences and history for this isolated beta account. Beta has no active scheduler or queue consumer. Preference changes, runs and retries are unavailable. Signing in here does not reconnect production automation.</span></div>}
      <div className="automation-callout automation-callout-warning" role="note"><AlertCircle size={16} aria-hidden="true" /><span><strong>Connect a live Unetwork account to configure automation.</strong> Demo data is synthetic; it does not create schedules, read provider license history, or scan an inbox.</span></div>
    </CardContent>
  </Card>;

  return <Card className="automation-workspace">
    <CardHeader className="automation-workspace-heading">
      <div><CardTitle>Scheduled automation</CardTitle><p className="panel-note mt-1">Account opt-ins, run status, and retry controls. Work uses the currently valid provider connection.</p></div>
      <Button variant="outline" size="sm" onClick={() => { setLoading(true); void refresh().catch(cause => setError(cause instanceof Error ? cause.message : "Refresh failed.")).finally(() => setLoading(false)); }} disabled={loading || busy}><RefreshCw size={14} aria-hidden="true" />Refresh</Button>
    </CardHeader>
    <CardContent className="automation-workspace-content">
      {disconnected && <div className="automation-callout" role="status"><AlertCircle size={16} aria-hidden="true" /><span><strong>Reconnect to continue.</strong> Expired or revoked authorization pauses queued work. NodeHub does not extend this session or refresh credentials unattended.</span></div>}
      {providerPaused && <div className="automation-callout automation-callout-warning" role="status"><AlertCircle size={16} aria-hidden="true" /><span><strong>Reward review is paused pending provider verification.</strong> The daily endpoint’s owner-share, UTC boundary, and pending-reward semantics have not been confirmed. The reward opt-in stays unavailable until that evidence is reviewed.</span></div>}

      <section className="automation-settings" aria-labelledby="automation-settings-heading">
        <div className="automation-section-heading"><div><h3 id="automation-settings-heading">Account preferences</h3><p className="panel-note">Schedules use America/Chicago and follow daylight saving time.</p></div></div>
        {loading && !currentDraft ? <p className="automation-empty" role="status">Loading automation settings…</p> : currentDraft ? <>
          <label className="automation-toggle-row">
            <span><strong>Daily reward review</strong><small>Previous full UTC day at 8 AM Central. Qualifies only above the uptime threshold and below the exact owner-earnings minimum.</small></span>
            <Switch checked={currentDraft.rewardReviewEnabled} onChange={event => updateDraft({ rewardReviewEnabled: event.target.checked })} aria-label="Enable daily reward review" disabled={busy || !executionAvailable || providerPaused && !currentDraft.rewardReviewEnabled} />
          </label>
          <div className="automation-threshold-grid">
            <label className="automation-field"><span>Uptime threshold (%)</span><Input inputMode="decimal" value={currentDraft.uptimePercent} onChange={event => updateDraft({ uptimePercent: event.target.value })} aria-invalid={uptimeBasisPoints === null} aria-describedby="automation-uptime-help" disabled={busy || !executionAvailable} /><small id="automation-uptime-help">Strictly greater than this value; up to two decimal places.</small></label>
            <label className="automation-field"><span>Owner earnings minimum (USD)</span><Input inputMode="decimal" value={currentDraft.rewardUsd} onChange={event => updateDraft({ rewardUsd: event.target.value })} aria-invalid={rewardMicros === null} aria-describedby="automation-reward-help" disabled={busy || !executionAvailable} /><small id="automation-reward-help">Strictly less than this exact amount; up to six decimal places.</small></label>
          </div>
          <label className="automation-toggle-row">
            <span><strong>Twice-daily NodeHub Messages triage</strong><small>Runs at 8 AM and 8 PM Central. Uses existing discovery, deduplication, and draft rules; no message is sent.</small></span>
            <Switch checked={currentDraft.messageTriageEnabled} onChange={event => updateDraft({ messageTriageEnabled: event.target.checked })} aria-label="Enable twice-daily NodeHub Messages triage" disabled={busy || !executionAvailable} />
          </label>
          <div className="automation-schedule-grid" aria-label="Next scheduled runs">
            <div><Clock3 size={15} aria-hidden="true" /><span><strong>Next reward review</strong><small>{!executionAvailable ? "Beta scheduling not connected" : !currentDraft.rewardReviewEnabled ? "Disabled" : providerPaused ? "Paused pending provider verification" : centralTime(status?.nextRewardRun)}</small></span></div>
            <div><Clock3 size={15} aria-hidden="true" /><span><strong>Next message triage</strong><small>{!executionAvailable ? "Beta scheduling not connected" : !currentDraft.messageTriageEnabled ? "Disabled" : centralTime(status?.nextMessageRun)}</small></span></div>
          </div>
          <div className="automation-preference-actions">
            {dirty && <Button variant="ghost" size="sm" onClick={discard} disabled={busy}><RotateCcw size={14} aria-hidden="true" />Discard changes</Button>}
            <Button size="sm" onClick={() => void save()} disabled={!dirty || !valid || busy || !executionAvailable}><Save size={14} aria-hidden="true" />Save preferences</Button>
          </div>
          {!valid && <p className="automation-validation" role="alert">Enter an uptime from 0 to 100 with at most two decimals and a nonnegative USD amount with at most six decimals.</p>}
        </> : <p className="automation-empty">Automation settings are unavailable.</p>}
      </section>

      <section className="automation-run-status" aria-labelledby="automation-run-status-heading">
        <div className="automation-section-heading"><div><h3 id="automation-run-status-heading">Run status</h3><p className="panel-note">Last successful run and current coverage are shown separately from queued work.</p></div>
          <div className="automation-run-now-actions">
            <Button size="sm" variant="outline" onClick={() => void runNow("reward_review")} disabled={busy || loading || !executionAvailable || disconnected || providerPaused}>Run reward review</Button>
            <Button size="sm" variant="outline" onClick={() => void runNow("message_triage")} disabled={busy || loading || !executionAvailable || disconnected}>Run message triage</Button>
          </div>
        </div>
        <div className="automation-last-success">
          <span className="metric-label">Last successful run</span>
          <strong>{lastSuccessful ? (lastSuccessful.kind === "reward_review" ? "Reward review" : "Message triage") : "No successful run recorded"}</strong>
          <small>{lastSuccessful ? centralTime(lastSuccessful.finishedAt ?? lastSuccessful.updatedAt) : "A partial or paused run is not counted as successful."}</small>
        </div>
        {recentRuns.length ? <div className="automation-run-list" role="table" aria-label="Recent automation runs">
          <div className="automation-run-header" role="row"><span role="columnheader">Automation</span><span role="columnheader">Started (Central)</span><span role="columnheader">Status and coverage</span><span role="columnheader">Action</span></div>
          {recentRuns.map(run => <div className="automation-run-row" role="row" key={run.runId}>
            <strong role="cell">{run.kind === "reward_review" ? "Reward review" : "Message triage"}</strong>
            <span role="cell">{centralTime(run.startedAt)}</span>
            <span className="automation-run-result" role="cell"><span data-state={run.state}>{runLabel(run.state)}</span><small>{runSummary(run)}</small></span>
            <span role="cell">{status && canRetry(run, status) && <Button size="sm" variant="outline" onClick={() => void retry(run)} disabled={busy || !executionAvailable}><RotateCcw size={13} aria-hidden="true" />Retry</Button>}</span>
          </div>)}
        </div> : <p className="automation-empty">{loading ? "Loading run history…" : "No automation runs have been recorded."}</p>}
        {lastSuccessful && <p className="automation-last-success-note"><Check size={14} aria-hidden="true" />Successful runs completed without an authorization or provider-read failure.</p>}
      </section>

      <p className="automation-boundary-note">{status?.executionContext === "isolated-beta" ? "Beta does not start scheduled work or sign-in catch-up. Stored history is not a claim of production account coverage." : "Unread inbox catch-up runs once on sign-in; unfinished work resumes after sign-in. Missed reward review checks cover at most the previous seven UTC dates. Older gaps remain unverified and are not treated as zero."}</p>
      {notice && <p className="automation-notice" role="status">{notice}</p>}
      {error && <p className="state-callout" role="alert">{error}</p>}
    </CardContent>
  </Card>;
}
