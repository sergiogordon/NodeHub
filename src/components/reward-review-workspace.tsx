import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, Clipboard, Download, RefreshCw, Save, X } from "lucide-react";
import {
  getRewardReviewCase,
  getRewardReviewDashboard,
  getRewardReviewDraft,
  markRewardReviewDraftSent,
  prepareRewardReviewDraft,
  rewardReviewCsvUrl,
  saveRewardReviewDraft,
  startAutomationRun,
  updateRewardReviewCase,
  type AutomationRun,
  type RewardReviewCase,
  type RewardReviewDashboard,
  type RewardReviewDraft,
  type RewardReviewEvidence,
} from "../lib/bff-client";
import { formatRelativeTime, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { createLicenseRouteRef } from "../lib/navigation";
import { operatorContextHref, useOperatorContext } from "../lib/operator-context";
import { formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { InsightsViewNav } from "./insights-view-nav";
import "./reward-review-workspace.css";

function exactUsd(micros: string | null | undefined) {
  if (micros === null || micros === undefined || !/^-?\d{1,15}$/.test(micros)) return "Not evaluated";
  const amount = BigInt(micros);
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(7, "0");
  return `${negative ? "-$" : "$"}${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

function rewardBasisLabel(uptimeThresholdBasisPoints: number | null | undefined, rewardThresholdMicros: string | null | undefined) {
  if (!Number.isSafeInteger(uptimeThresholdBasisPoints) || rewardThresholdMicros == null) return "Review basis unavailable";
  const uptime = (Number(uptimeThresholdBasisPoints) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return "Basis: uptime > " + uptime + "% · owner earnings < " + exactUsd(rewardThresholdMicros);
}

function reportDateLabel(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Reporting date unavailable";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "2-digit", year: "numeric" }).format(new Date(`${value}T00:00:00.000Z`));
}

function observedTime(value: string | null | undefined) {
  if (!value) return "Observation time unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Observation time unavailable";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
}

function runStatusLabel(run: AutomationRun | null | undefined) {
  if (!run) return "Not evaluated";
  if (run.state === "paused" && run.errorCode === "RECONNECT_TO_CONTINUE") return "Reconnect to continue";
  if (run.state === "paused" && run.errorCode === "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED") return "Provider record verification required";
  if (run.state === "partial") return "Partial review";
  if (run.state === "failed") return "Run failed";
  if (run.state === "running" || run.state === "queued") return "In progress";
  return "Completed";
}

function TableEvidence({ evidence, masked, identity, onSelect }: { evidence: RewardReviewCase; masked: boolean; identity: string; onSelect: (caseId: string) => void }) {
  const latest = evidence.latestEvidence;
  const licenseRouteRef = operatorContextHref("#/licenses", { licenseId: createLicenseRouteRef(identity, evidence.licenseId) });
  return <div className="reward-review-row" role="row">
    <div className="reward-review-license" role="cell">
      <a href={licenseRouteRef} onClick={event => event.stopPropagation()}>{evidence.alias || "Unnamed license"}</a>
      <span className="reward-review-license-id">{maskIdentifier(evidence.licenseId, masked)}</span>
    </div>
    <div className="reward-review-mobile-fact" role="cell" data-label="UTC date">{latest ? `${latest.reportingDate} UTC` : "Not evaluated"}</div>
    <div className="reward-review-mobile-fact" role="cell" data-label="Uptime">{latest?.uptime === null || latest?.uptime === undefined ? "Not evaluated" : formatUptime(latest.uptime)}</div>
    <div className="reward-review-mobile-fact reward-review-earnings" role="cell" data-label="Owner earnings">
      {latest?.ownerRewardMicros == null ? "Not evaluated" : <><strong>{exactUsd(latest.ownerRewardMicros)}</strong><small>{latest.ownerRewardMicros} micro-units</small><small>{rewardBasisLabel(latest.uptimeThresholdBasisPoints, latest.rewardThresholdMicros)}</small></>}
    </div>
    <div className="reward-review-mobile-fact" role="cell" data-label="First occurrence">{`${evidence.firstOccurrence} UTC`}</div>
    <div className="reward-review-mobile-fact" role="cell" data-label="Latest occurrence">{`${evidence.latestOccurrence} UTC`}</div>
    <div className="reward-review-freshness reward-review-mobile-fact" role="cell" data-label="Reporting freshness">{latest ? <><span>{formatRelativeTime(latest.observedAt)}</span><small>{formatTimestampUtc(latest.observedAt)} UTC</small></> : "No complete record"}</div>
    <div className="reward-review-row-action" role="cell"><Button size="sm" variant="ghost" data-case-trigger={evidence.caseId} aria-label={`Review case for ${evidence.alias || "unnamed license"}`} onClick={() => onSelect(evidence.caseId)}>Review case <ArrowRight size={14} aria-hidden="true" /></Button></div>
  </div>;
}

function EvidenceHistory({ rows }: { rows: RewardReviewEvidence[] }) {
  if (!rows.length) return <p className="reward-review-empty">No daily evidence has been retained for this case.</p>;
  return <div className="reward-case-history" role="table" aria-label="Evidence history for this case">
    <div role="rowgroup"><div className="reward-case-history-header" role="row"><span role="columnheader">UTC date</span><span role="columnheader">Uptime</span><span role="columnheader">Owner earnings</span><span role="columnheader">Observed at (UTC)</span><span role="columnheader">Evidence</span></div></div>
    <div role="rowgroup">{rows.map(row => <div className="reward-case-history-row" role="row" key={`${row.runId ?? row.evidenceId}:${row.reportingDate}`}>
      <span data-label="UTC date" role="cell">{row.reportingDate} UTC</span>
      <span data-label="Uptime" role="cell">{row.uptime === null ? "Not evaluated" : formatUptime(row.uptime)}</span>
      <span data-label="Owner earnings" role="cell">{row.ownerRewardMicros === null ? "Not evaluated" : <><strong>{exactUsd(row.ownerRewardMicros)}</strong><small>{row.ownerRewardMicros} micro-units</small></>}</span>
      <span data-label="Observed at (UTC)" role="cell">{formatTimestampUtc(row.observedAt)} UTC</span>
      <span data-label="Evidence" role="cell"><span>{row.state === "not_evaluated" ? row.failureCode === "RECONNECT_TO_CONTINUE" ? "Reconnect to continue" : "Not evaluated" : row.state === "recovered" ? "Measured recovery" : row.state === "qualifies" ? "Meets review criteria" : "Observed; recovery not established"}</span><small>{rewardBasisLabel(row.uptimeThresholdBasisPoints, row.rewardThresholdMicros)}</small></span>
    </div>)}</div>
  </div>;
}

function CaseDetail({ item, identity, onBack, onChanged, onPrepareFollowUp }: { item: RewardReviewCase; identity: string; onBack: () => void; onChanged: () => Promise<void>; onPrepareFollowUp: (caseId: string) => Promise<void> }) {
  const [response, setResponse] = useState(item.supportResponse ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const masked = useLicenseIdsMasked(identity);
  const { context } = useOperatorContext();
  const heading = useRef<HTMLHeadingElement>(null);
  // Opening a case replaces the list, so focus moves to the case heading.
  useEffect(() => { heading.current?.focus(); }, []);
  const saveResponse = async () => {
    setBusy(true); setError(null); setNotice(null);
    try { await updateRewardReviewCase(item.caseId, { supportResponse: response }); await onChanged(); setNotice("Support response recorded."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Response could not be saved."); }
    finally { setBusy(false); }
  };
  const closeCase = async (state: "resolved" | "dismissed") => {
    setBusy(true); setError(null); setNotice(null);
    try { await updateRewardReviewCase(item.caseId, { state }); await onChanged(); onBack(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Case status could not be saved."); }
    finally { setBusy(false); }
  };
  const licenseRef = operatorContextHref("#/licenses", { licenseId: createLicenseRouteRef(identity, item.licenseId) });
  return <div className="reward-review-workspace">
    <InsightsViewNav active="reward-review" context={context} />
    <button type="button" className="reward-review-back" aria-label="Back to Reward review queue" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Reward review</button>
    <div className="reward-case-title-row">
      <div><h2 ref={heading} tabIndex={-1}>{item.alias || "Unnamed license"} · {maskIdentifier(item.licenseId, masked.masked)}</h2><p className="panel-note">First occurrence {item.firstOccurrence} UTC · latest occurrence {item.latestOccurrence} UTC</p></div>
      <div className="reward-case-markers"><span className="reward-status-marker">Open case</span>{item.firstMarkedSentAt && <span className="reward-sent-marker"><Check size={13} aria-hidden="true" />Marked sent by you</span>}</div>
    </div>
    <p className="reward-case-sent-detail">{item.firstMarkedSentAt ? `Marked sent by you on ${formatTimestampUtc(item.firstMarkedSentAt)} UTC.` : "This case has not been reported to support."}</p>
    <section className="reward-review-section" aria-labelledby="reward-case-evidence-title">
      <div className="reward-review-section-heading"><div><h3 id="reward-case-evidence-title">Evidence for this case</h3><p className="panel-note">Daily records for this license.</p></div><a className="section-link" href={licenseRef}>Open license <ArrowUpRight size={14} aria-hidden="true" /></a></div>
      <EvidenceHistory rows={item.evidence ?? []} />
    </section>
    <section className="reward-case-status-grid" aria-label="Support response and measured recovery">
      <div className="reward-case-status-block"><h3>Support response</h3><strong>{item.supportStatus === "responded" ? "Response recorded" : item.supportStatus === "waiting" ? "Waiting for support" : "Not reported"}</strong><p>{item.supportResponseAt ? `Recorded ${formatTimestampUtc(item.supportResponseAt)} UTC` : "This tracks what support said, separately from license performance."}</p></div>
      <div className="reward-case-status-block"><h3>Measured recovery</h3><strong>{item.measuredRecovery === "recovered" ? `Recovery observed · ${item.recoveryDate} UTC` : "Not established"}</strong><p>A later complete day must meet both the configured uptime and minimum reward thresholds. Missing data cannot establish recovery.</p></div>
    </section>
    <section className="reward-case-actions-grid">
      <div className="reward-case-response"><h3>Record support response</h3><p className="panel-note">Add the response or notes you received for this case.</p><label className="sr-only" htmlFor="reward-case-response">Support response</label><textarea id="reward-case-response" value={response} maxLength={4000} onChange={event => setResponse(event.target.value)} placeholder="Enter support response or notes" /><div className="reward-case-response-footer"><span className="panel-note">{response.length}/4000</span><Button size="sm" onClick={() => void saveResponse()} disabled={busy || !response.trim()}><Save size={14} aria-hidden="true" />Save response</Button></div></div>
      <div className="reward-case-actions"><h3>Case actions</h3><p className="panel-note">Follow-ups are prepared manually and are never scheduled.</p><Button variant="outline" onClick={() => void onPrepareFollowUp(item.caseId)} disabled={busy}>Prepare grouped follow-up</Button><Button variant="outline" onClick={() => void closeCase("resolved")} disabled={busy}>Resolve case</Button><Button variant="ghost" onClick={() => void closeCase("dismissed")} disabled={busy}>Dismiss case</Button></div>
    </section>
    {notice && <p role="status" className="reward-review-notice">{notice}</p>}{error && <p role="alert" className="state-callout">{error}</p>}
  </div>;
}

export function RewardReviewWorkspace({ identity = "anonymous", demo = false }: { identity?: string; demo?: boolean }) {
  const { context } = useOperatorContext();
  const [dashboard, setDashboard] = useState<RewardReviewDashboard | null>(null);
  const [selectedCase, setSelectedCase] = useState<RewardReviewCase | null>(null);
  const [selectedDraft, setSelectedDraft] = useState<RewardReviewDraft | null>(null);
  const [draftFields, setDraftFields] = useState({ recipient: "support@unetwork.io", subject: "", body: "" });
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<string | null>(null);
  const ids = useLicenseIdsMasked(identity);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const returnFocusTo = useRef<string | null>(null);
  // Closing a case returns focus to the row that opened it; if that row is gone
  // (resolved or dismissed), to the page heading.
  useEffect(() => {
    if (selectedCase || returnFocusTo.current === null) return;
    const caseId = returnFocusTo.current;
    returnFocusTo.current = null;
    const trigger = Array.from(document.querySelectorAll<HTMLElement>("[data-case-trigger]")).find(element => element.dataset.caseTrigger === caseId);
    (trigger ?? listHeading.current)?.focus();
  }, [selectedCase]);

  const refresh = useCallback(async () => {
    const result = await getRewardReviewDashboard();
    setDashboard(result);
    if (selectedCase) {
      try { setSelectedCase(await getRewardReviewCase(selectedCase.caseId)); }
      catch { setSelectedCase(null); }
    }
    if (selectedDraft && !dirty) {
      try {
        const latest = await getRewardReviewDraft(selectedDraft.draftId);
        setSelectedDraft(latest);
        setDraftFields({ recipient: latest.recipient, subject: latest.subject, body: latest.body });
      } catch { setSelectedDraft(null); }
    } else if (!selectedDraft) {
      const firstDraft = result.drafts.find(draft => draft.state === "draft");
      if (firstDraft) {
        const full = await getRewardReviewDraft(firstDraft.draftId);
        setSelectedDraft(full);
        setDraftFields({ recipient: full.recipient, subject: full.subject, body: full.body });
      }
    }
  }, [dirty, selectedCase, selectedDraft]);

  useEffect(() => {
    if (demo) {
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true); setError(null);
    void getRewardReviewDashboard(undefined, controller.signal).then(async result => {
      if (controller.signal.aborted) return;
      setDashboard(result);
      const firstDraft = result.drafts.find(draft => draft.state === "draft");
      if (firstDraft) {
        const full = await getRewardReviewDraft(firstDraft.draftId, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSelectedDraft(full);
        setDraftFields({ recipient: full.recipient, subject: full.subject, body: full.body });
      }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Reward review could not be loaded."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [demo, identity]);

  const run = dashboard?.status.latestRewardRun ?? null;
  const cases = dashboard?.cases.filter(item => item.state === "open") ?? [];
  const waiting = cases.filter(item => item.supportStatus === "waiting");
  const reportQualifyingCount = cases.filter(item =>
    item.supportStatus === "unreported" &&
    item.latestEvidence?.reportingDate === run?.reportingDate &&
    item.latestEvidence?.state === "qualifies"
  ).length;
  const reportDate = run?.reportingDate ?? null;
  const coverageExpected = run?.totalLicenses === null || run?.totalLicenses === undefined ? null : run.totalLicenses * 4;
  const createDraft = async (action: "generate" | "regenerate" | "follow_up", caseIds?: string[]) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const draft = await prepareRewardReviewDraft({ action, ...(action === "regenerate" && selectedDraft ? { draftId: selectedDraft.draftId } : {}), ...(caseIds ? { caseIds } : {}) });
      setSelectedDraft(draft); setDraftFields({ recipient: draft.recipient, subject: draft.subject, body: draft.body }); setDirty(false);
      setNotice(action === "follow_up" ? "Manual follow-up draft prepared." : "Grouped support draft prepared.");
      await refresh();
      setSelectedDraft(draft); setDraftFields({ recipient: draft.recipient, subject: draft.subject, body: draft.body });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The grouped draft could not be prepared."); }
    finally { setBusy(false); }
  };
  const saveDraft = async () => {
    if (!selectedDraft) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const saved = await saveRewardReviewDraft(selectedDraft.draftId, draftFields);
      setSelectedDraft(saved); setDraftFields({ recipient: saved.recipient, subject: saved.subject, body: saved.body }); setDirty(false); setNotice("Draft changes saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The draft could not be saved."); }
    finally { setBusy(false); }
  };
  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(`To: ${draftFields.recipient}\nSubject: ${draftFields.subject}\n\n${draftFields.body}`);
      setCopyState("Email copied. This does not mark it sent.");
    } catch { setCopyState("Clipboard access is unavailable. Select and copy the draft text."); }
  };
  const markSent = async () => {
    if (!selectedDraft || dirty) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const marked = await markRewardReviewDraftSent(selectedDraft.draftId);
      setSelectedDraft(marked); setNotice("Marked sent by you. NodeHub did not send the email."); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The manual status could not be recorded."); }
    finally { setBusy(false); }
  };
  const selectCase = async (caseId: string) => {
    setBusy(true); setError(null);
    try { const next = await getRewardReviewCase(caseId); returnFocusTo.current = caseId; setSelectedCase(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The case could not be loaded."); }
    finally { setBusy(false); }
  };
  const backToList = () => { setSelectedCase(null); setError(null); };
  const prepareFollowUp = async (caseId: string) => { setSelectedCase(null); await createDraft("follow_up", [caseId]); };
  const runNow = async () => {
    if (!dashboard?.status.providerSemanticsVerified) return;
    setBusy(true); setError(null); setNotice(null);
    try { await startAutomationRun("reward_review"); await refresh(); setNotice("Reward review queued."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Reward review could not be started."); }
    finally { setBusy(false); }
  };

  if (demo) return <div className="reward-review-workspace">
    <InsightsViewNav active="reward-review" context={context} />
    <div className="reward-review-heading-row"><div><h2>Reward review</h2><p className="panel-note">Licenses with strong uptime but low owner rewards.</p></div></div>
    <div className="state-callout reward-review-gate" role="note"><strong>Reward review needs a live Unetwork account.</strong><span>Demo data cannot show owner shares or daily reward history, so no cases or support drafts are created.</span></div>
  </div>;

  if (selectedCase) return <CaseDetail item={selectedCase} identity={identity} onBack={backToList} onChanged={refresh} onPrepareFollowUp={prepareFollowUp} />;

  return <div className="reward-review-workspace">
    <InsightsViewNav active="reward-review" context={context} />
    <div className="reward-review-heading-row">
      <div><h2 ref={listHeading} tabIndex={-1}>Reward review</h2><p className="panel-note">{reportDate ? `Review findings for ${reportDate} UTC` : "Run a review to see findings."}</p>{run?.startedAt && <p className="reward-review-observed">Checked at {observedTime(run.startedAt)}</p>}{run && <p className="reward-review-observed">{rewardBasisLabel(run.uptimeThresholdBasisPoints, run.rewardThresholdMicros)}</p>}</div>
      <Button variant="outline" size="sm" onClick={() => void refresh().catch(cause => setError(cause instanceof Error ? cause.message : "Refresh failed."))} disabled={loading || busy}><RefreshCw size={14} aria-hidden="true" />Refresh</Button>
    </div>
    <div className="reward-review-warning" role="note"><strong>Rewards may still change after a day ends.</strong></div>
    {!dashboard?.status.providerSemanticsVerified && <div className="state-callout reward-review-gate" role="status"><strong>Reward scheduling is paused until the provider record is verified.</strong><span>Owner share, day boundaries and pending rewards still need confirming. Nothing is counted as zero in the meantime.</span></div>}
    <section className="reward-review-coverage" aria-label="Review coverage">
      <div><span className="metric-label">Coverage</span><strong>{run ? `${run.evaluatedCount.toLocaleString()} daily records evaluated${coverageExpected !== null ? ` of ${coverageExpected.toLocaleString()}` : ""}` : "Not evaluated"}</strong><small>{run ? runStatusLabel(run) : dashboard?.status.providerGateCode ? "Waiting for provider record verification" : "No completed reward-review run"}</small></div>
      <div className="reward-review-coverage-unknown"><span className="metric-label">Not evaluated</span><strong>{run ? run.notEvaluatedCount.toLocaleString() : "—"}</strong><small>Missing or uncertain data stays unknown.</small></div>
    </section>
    <section className="reward-review-section" aria-labelledby="reward-review-findings-title">
      <div className="reward-review-section-heading"><div><h3 id="reward-review-findings-title">Licenses meeting review criteria</h3><p className="panel-note">Uptime above the threshold and owner rewards below the minimum.</p></div><Button variant="outline" size="sm" onClick={() => void runNow()} disabled={busy || !dashboard?.status.providerSemanticsVerified}><RefreshCw size={14} aria-hidden="true" />Run review</Button></div>
      {loading ? <p className="reward-review-empty" role="status">Loading reward-review findings…</p> : cases.length ? <div className="reward-review-table" role="table" aria-label="Open reward-review cases">
        <div role="rowgroup"><div className="reward-review-table-header" role="row"><span role="columnheader">License</span><span role="columnheader">UTC date</span><span role="columnheader">Uptime</span><span role="columnheader">Owner earnings</span><span role="columnheader">First occurrence</span><span role="columnheader">Latest occurrence</span><span role="columnheader">Reporting freshness</span><span role="columnheader">Case</span></div></div>
        <div role="rowgroup">{cases.map(item => <TableEvidence key={item.caseId} evidence={item} identity={identity} masked={ids.masked} onSelect={selectCase} />)}</div>
      </div> : <p className="reward-review-empty">No evaluated findings are available. Coverage and provider verification status are shown above.</p>}
    </section>
    <section className="reward-review-draft-layout">
      <div className="reward-review-draft-editor">
        <div className="reward-review-section-heading"><div><h3>Grouped support email draft</h3><p className="panel-note">Review and edit the draft before using it. Copying or downloading does not mark it sent.</p></div>{selectedDraft?.evidenceStale && <span className="reward-stale-marker">New evidence available</span>}</div>
        {selectedDraft ? <>
          {selectedDraft.state === "marked_sent" && <p className="reward-review-notice" role="status">Marked sent by you on {formatTimestampUtc(selectedDraft.markedSentAt)} UTC. NodeHub did not send the email.</p>}
          <p className="reward-review-observed">{rewardBasisLabel(selectedDraft.uptimeThresholdBasisPoints, selectedDraft.rewardThresholdMicros)}</p>
          <label className="reward-review-field"><span>To</span><input value={draftFields.recipient} readOnly={selectedDraft.state === "marked_sent"} onChange={event => { setDirty(true); setDraftFields(value => ({ ...value, recipient: event.target.value })); }} /></label>
          <label className="reward-review-field"><span>Subject</span><input value={draftFields.subject} readOnly={selectedDraft.state === "marked_sent"} onChange={event => { setDirty(true); setDraftFields(value => ({ ...value, subject: event.target.value })); }} /></label>
          <label className="reward-review-field reward-review-message"><span>Message</span><textarea value={draftFields.body} readOnly={selectedDraft.state === "marked_sent"} onChange={event => { setDirty(true); setDraftFields(value => ({ ...value, body: event.target.value })); }} /></label>
          {dirty && <p className="panel-note" role="status">Unsaved edits are preserved until you save or explicitly regenerate this draft.</p>}
          <div className="reward-review-actions">
            <Button variant="outline" size="sm" onClick={() => void copyEmail()}><Clipboard size={14} aria-hidden="true" />Copy email</Button>
      <Button asChild variant="outline" size="sm"><a href={rewardReviewCsvUrl(selectedDraft.draftId)} download><Download size={14} aria-hidden="true" />Download evidence CSV</a></Button>
            {dirty && <Button variant="outline" size="sm" onClick={() => void saveDraft()} disabled={busy}><Save size={14} aria-hidden="true" />Save changes</Button>}
            {selectedDraft.evidenceStale && <Button variant="outline" size="sm" onClick={() => void createDraft("regenerate")} disabled={busy || selectedDraft.state === "marked_sent"}>Regenerate draft</Button>}
            <Button size="sm" onClick={() => void markSent()} disabled={busy || dirty || selectedDraft.state === "marked_sent"}>Mark sent</Button>
          </div>
          {copyState && <p className="panel-note" role="status">{copyState}</p>}
        </> : <div className="reward-review-empty"><p>No grouped draft is ready yet.</p><Button variant="outline" size="sm" onClick={() => void createDraft("generate")} disabled={busy || !dashboard?.status.providerSemanticsVerified || reportQualifyingCount === 0}>Prepare grouped draft</Button></div>}
      </div>
      <aside className="reward-review-support-summary" aria-labelledby="reward-waiting-title"><h3 id="reward-waiting-title">Waiting for support</h3><p className="panel-note">Open cases reported by you and not yet marked with a response.</p><strong>{waiting.length.toLocaleString()}</strong><p>{waiting.length ? `${waiting.length} case${waiting.length === 1 ? " is" : "s are"} awaiting a support response.` : "No open cases are currently waiting for support."}</p></aside>
    </section>
    {notice && <p className="reward-review-notice" role="status">{notice}</p>}{error && <p className="state-callout" role="alert">{error}</p>}
  </div>;
}
