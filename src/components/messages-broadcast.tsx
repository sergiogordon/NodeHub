import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CircleCheckBig, Info, LoaderCircle, LockKeyhole, Megaphone, RefreshCw, Send, ShieldCheck, Trash2, Users, X } from "lucide-react";
import {
  confirmLicenseBroadcast,
  getLicenseBroadcastAudience,
  LicenseMessagingError,
  licenseMessagingErrorMessage,
  LICENSE_BROADCAST_AUDIENCES,
  previewLicenseBroadcast,
  type LicenseBroadcastAudienceData,
  type LicenseBroadcastAudienceId,
  type LicenseBroadcastPreview,
  type LicenseBroadcastResult,
} from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatTimestampUtc } from "../lib/reward-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

const MAX_BROADCAST_LENGTH = 5000;

function shortLicenseId(value: string) {
  return value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
}

function exclusionLabel(reason: string) {
  const labels: Record<string, string> = {
    NO_ACTIVE_LEASE: "No active lease",
    MESSAGING_NO_ACTIVE_LEASE: "No active lease",
    THEIR_OPT_IN_REQUIRED: "Operator disabled messaging",
    MY_OPT_IN_REQUIRED: "Messaging opt-in missing",
    MESSAGING_NOT_ELIGIBLE: "Not eligible for messaging",
    MESSAGING_BLOCKED: "Messaging blocked",
    MESSAGING_ELIGIBILITY_UNAVAILABLE: "Eligibility could not be verified",
    DUPLICATE_ULO: "Same operator on an earlier license",
    ULO_IDENTITY_UNAVAILABLE: "Operator identity unavailable",
    AUDIENCE_TRUNCATED: "Beyond one audience read",
  };
  return labels[reason] ?? reason.replaceAll("_", " ").toLocaleLowerCase();
}

function coverageNote(reason: string | undefined) {
  return reason === "audience_truncated" ? "NodeHub reached its per-read limit before it finished checking." : reason === "some_targets_unresolved" ? "Some licenses could not be checked." : reason === "audience_truncated_and_unresolved" ? "NodeHub reached its per-read limit and some licenses could not be checked." : "NodeHub could not verify the whole audience.";
}

function errorText(error: unknown) {
  return licenseMessagingErrorMessage(error instanceof LicenseMessagingError ? error.code : "MESSAGING_REQUEST_FAILED");
}

// `startResourceRead` publishes the server's error code, so the panel keeps the
// precise reason (opt-in required, invalid audience) instead of the generic line.
function readErrorText(resource: Resource<LicenseBroadcastAudienceData> | null) {
  if (!resource) return "";
  if (resource.errorCode === "BFF_INVALID_JSON" || resource.errorCode === "BFF_ENVELOPE_INVALID") return "The server returned an unreadable broadcast audience response. Retry audience resolution; if it keeps failing, share the diagnostic code with your NodeHub administrator. Nothing has been sent.";
  if (!resource.errorCode || resource.errorCode === "MESSAGING_BROADCAST_REQUEST_FAILED" || resource.errorCode === "BFF_READ_FAILED") return "NodeHub could not resolve this account’s broadcast audience. Retry audience resolution; nothing has been sent.";
  return licenseMessagingErrorMessage(resource.errorCode ?? "MESSAGING_BROADCAST_AUDIENCE_INVALID");
}

function AudienceSummary({ data, exclusions }: { data: LicenseBroadcastAudienceData; exclusions: Array<[string, number]> }) {
  const unexamined = Math.max(0, data.counts.excluded - data.excluded.length);
  return <>
    <div className="message-broadcast-count-figures">
      <span className="message-broadcast-count-value">{data.counts.eligible.toLocaleString()}</span>
      <span className="message-broadcast-count-label">{data.counts.eligible === 1 ? "selected recipient" : "selected recipients"}</span>
    </div>
    <p className="message-broadcast-count-detail">Checked {data.coverage.checkedLicenses.toLocaleString()} of {data.counts.totalLicenses.toLocaleString()} bound, leased {data.counts.totalLicenses === 1 ? "license" : "licenses"} · {data.counts.excluded.toLocaleString()} excluded</p>
    {data.counts.excluded > 0 && <details className="message-broadcast-exclusion-detail text-[.8125rem] font-semibold text-[var(--text-strong)]">
      <summary>{data.counts.excluded.toLocaleString()} excluded · Inspect exclusions</summary>
      <div className="mt-2 grid gap-2">
        {exclusions.length > 0 && <ul className="message-broadcast-exclusions">{exclusions.map(([reason, value]) => <li key={reason}><span>{exclusionLabel(reason)}</span><span>{value.toLocaleString()}</span></li>)}</ul>}
        {data.excluded.length > 0 && <ul className="message-broadcast-exclusions">{data.excluded.map(entry => <li key={entry.licenseId}><span>{entry.alias || "Unnamed license"} · <span className="font-mono">{shortLicenseId(entry.licenseId)}</span></span><span>{exclusionLabel(entry.reason)}</span></li>)}</ul>}
        {unexamined > 0 && <p className="message-broadcast-sample">{unexamined.toLocaleString()} of these were past this read&rsquo;s recipient limit, so NodeHub never examined them, and this is not a judgement about the license.</p>}
      </div>
    </details>}
    {data.sample.length > 0 && <p className="message-broadcast-sample">Includes {data.sample.map(entry => entry.alias || "Unnamed license").join(", ")}{data.counts.eligible > data.sample.length ? ` and ${(data.counts.eligible - data.sample.length).toLocaleString()} more` : ""}</p>}
    {data.coverage.state === "partial" && <p className="message-broadcast-warning"><AlertTriangle size={14} aria-hidden="true" />{coverageNote(data.coverage.reason)} Because the audience is incomplete, NodeHub will not prepare a broadcast for it — refresh to try resolving the full set.</p>}
    {data.coverage.state === "complete" && data.counts.eligible === 0 && <p className="message-broadcast-warning"><Info size={14} aria-hidden="true" />No license currently qualifies for this audience, so there is nothing to broadcast.</p>}
  </>;
}

type SendState =
  | { phase: "idle" }
  | { phase: "sending" }
  | { phase: "sent"; result: LicenseBroadcastResult }
  | { phase: "unconfirmed"; result?: LicenseBroadcastResult };

export function MessageBroadcastPanel({ identity, revision, onUnauthorized, onClose }: { identity: string; revision: number; onUnauthorized: () => void; onClose: () => void }) {
  const [audience, setAudience] = useState<LicenseBroadcastAudienceId>(LICENSE_BROADCAST_AUDIENCES[0].id);
  const [draft, setDraft] = useState("");
  const [resource, setResource] = useState<Resource<LicenseBroadcastAudienceData> | null>(null);
  const [preview, setPreview] = useState<LicenseBroadcastPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [send, setSend] = useState<SendState>({ phase: "idle" });
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<"composer" | "trigger" | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  // The exact text the server bound to the review, held apart from live state so
  // the confirmation dialog can never show or submit a different message.
  const reviewedText = useRef("");
  const reviewedAudienceKey = useRef("");
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const confirmCheckbox = useRef<HTMLInputElement>(null);
  const confirmTrigger = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | null>(null);
  const commandBusy = useRef(false);
  const audienceKey = [identity, audience, revision, attempt].join(":");
  const activeAudienceKey = useRef(audienceKey);
  activeAudienceKey.current = audienceKey;
  const current = resource?.identity === audienceKey ? resource : null;
  // Switching audiences drops the previous selection instead of showing it as
  // the new one, so an unread audience is "loading", never a failed read.
  const resolving = !current || current.loading;
  const blocked = Boolean(current && !current.loading && !current.data);
  const data = current?.data ?? null;
  // Only a fully checked audience can be reviewed, and the server enforces the
  // same rule: a partial audience is refused rather than silently narrowed.
  const complete = data?.coverage.state === "complete" && !data.coverage.truncated;
  const recipients = complete ? data?.counts.eligible ?? 0 : 0;
  const sending = busy || send.phase === "sending";
  const message = draft.trim();
  const canReview = recipients > 0 && message.length > 0 && !sending && !resolving;
  const exclusions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of data?.exclusions ?? []) counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + entry.count);
    return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  }, [data]);

  useEffect(() => startResourceRead(audienceKey, signal => getLicenseBroadcastAudience(audience, undefined, signal), setResource, onUnauthorized), [audienceKey, audience, onUnauthorized]);
  useEffect(() => {
    request.current?.abort();
    commandBusy.current = false;
    setBusy(false); setConfirmationOpen(false); setPreview(null); setConfirmed(false);
  }, [audienceKey]);
  useEffect(() => () => request.current?.abort(), []);
  // The native dialog owns the focus trap, the backdrop, and Escape; this only
  // opens it and moves focus onto the confirm control inside.
  useEffect(() => {
    if (!confirmationOpen) return;
    const dialog = confirmDialog.current;
    if (!dialog || dialog.open || typeof dialog.showModal !== "function") return;
    dialog.showModal();
    confirmCheckbox.current?.focus();
  }, [confirmationOpen]);
  useEffect(() => {
    if (!pendingFocus) return;
    if (pendingFocus === "composer") composer.current?.focus();
    else confirmTrigger.current?.focus();
    setPendingFocus(null);
  }, [pendingFocus]);

  const chooseAudience = (value: LicenseBroadcastAudienceId) => {
    if (sending || value === audience) return;
    setAudience(value);
    setConfirmationOpen(false);
    setPreview(null);
    setConfirmed(false);
    setSend({ phase: "idle" });
    setNotice("");
  };
  const retryAudience = () => {
    if (resolving || sending) return;
    // Invalidate a prepared review before replacing its eligibility snapshot.
    setConfirmationOpen(false); setPreview(null); setConfirmed(false); setNotice("");
    setAttempt(value => value + 1);
  };
  const review = async () => {
    if (!canReview || commandBusy.current) return;
    commandBusy.current = true;
    const reviewKey = audienceKey;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setNotice(""); setPreview(null); setConfirmed(false);
    try {
      const value = await previewLicenseBroadcast(audience, message, controller.signal, undefined, data?.resolutionId);
      if (controller.signal.aborted || activeAudienceKey.current !== reviewKey) return;
      reviewedText.current = message;
      reviewedAudienceKey.current = reviewKey;
      setPreview(value);
      window.requestAnimationFrame(() => reviewHeading.current?.focus({ preventScroll: true }));
    } catch (error) {
      if (!controller.signal.aborted && activeAudienceKey.current === reviewKey) { setNotice(errorText(error)); if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized(); }
    } finally {
      if (request.current === controller) { request.current = null; commandBusy.current = false; }
      if (!controller.signal.aborted && activeAudienceKey.current === reviewKey) setBusy(false);
    }
  };
  // Escape (the dialog's own cancel event) and Cancel both leave the review and
  // return to the composer with the typed draft intact. Nothing is sent.
  const closeConfirmation = (returnToEditing: boolean) => {
    const dialog = confirmDialog.current;
    if (dialog?.open && typeof dialog.close === "function") dialog.close();
    setConfirmationOpen(false);
    setConfirmed(false);
    if (returnToEditing) { setPreview(null); setPendingFocus("composer"); }
    else setPendingFocus("trigger");
  };
  const sendConfirmed = async () => {
    if (!preview || !confirmed || sending || reviewedAudienceKey.current !== activeAudienceKey.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setNotice(""); setSend({ phase: "sending" }); setConfirmationOpen(false);
    try {
      const value = await confirmLicenseBroadcast(preview.confirmationId, controller.signal);
      if (controller.signal.aborted) return;
      setPreview(null); setConfirmed(false);
      if (value.state === "verified") { setSend({ phase: "sent", result: value }); setDraft(""); }
      else setSend({ phase: "unconfirmed", result: value });
    } catch (error) {
      if (!controller.signal.aborted) { setSend({ phase: "unconfirmed" }); setNotice("The broadcast result could not be confirmed. Do not retry automatically; refresh account message history and verify what was delivered."); if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized(); }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const reset = () => {
    request.current?.abort();
    setConfirmationOpen(false); setPreview(null); setConfirmed(false); setSend({ phase: "idle" }); setNotice(""); setDraft("");
  };

  return <Card className="message-broadcast-panel" aria-label="Broadcast to eligible ULOs" aria-busy={sending || resolving}>
    <CardHeader className="message-panel-header">
      <div>
        <CardTitle className="flex items-center gap-2"><Megaphone size={16} aria-hidden="true" />Broadcast to ULOs</CardTitle>
        <p className="panel-note mt-1">Choosing an audience automatically resolves eligible licenses on the server for your account. Review the count, then prepare one message.</p>
      </div>
      <div className="message-broadcast-header-actions">
        {data && <Badge variant={complete ? "info" : "warning"}>{complete ? "Audience resolved" : "Audience incomplete"}</Badge>}
        <Button variant="ghost" size="icon" aria-label="Close broadcast" onClick={onClose}><X size={17} aria-hidden="true" /></Button>
      </div>
    </CardHeader>
    <CardContent className="message-broadcast-body">
      <fieldset className="message-broadcast-audience">
        <legend>Who should receive this broadcast</legend>
        {LICENSE_BROADCAST_AUDIENCES.map(option => <label key={option.id} className={`message-broadcast-option ${audience === option.id ? "is-selected" : ""}`}>
          <input type="radio" name="broadcast-audience" value={option.id} checked={audience === option.id} disabled={sending} onChange={() => chooseAudience(option.id)} />
          <span><strong>{option.label}</strong><span>{option.description}</span><span className="message-broadcast-option-scope">{option.scope}</span></span>
        </label>)}
      </fieldset>

      <section className="message-broadcast-audience-read" aria-label="Server-resolved broadcast audience">
        {resolving && <p role="status" className="message-broadcast-line"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Selecting every eligible license for this account…</p>}
        {!resolving && data && <div className="message-broadcast-count" role="status" aria-live="polite"><AudienceSummary data={data} exclusions={exclusions} /></div>}
        {blocked && <div className="message-broadcast-blocked" role="alert"><AlertTriangle size={16} aria-hidden="true" /><div><p>{readErrorText(current) || "NodeHub could not resolve which licenses qualify for this audience."}</p><p className="message-broadcast-blocked-note">A broadcast cannot be prepared until the server resolves this audience.</p></div></div>}
        <div className="message-broadcast-read-actions">
          <Button size="sm" variant="outline" disabled={resolving || sending} onClick={retryAudience}><RefreshCw size={14} aria-hidden="true" />{resolving ? "Resolving audience…" : data ? "Refresh audience" : "Retry audience resolution"}</Button>
          {current?.errorCode && <span className="message-broadcast-code">{current.errorCode}</span>}
        </div>
      </section>

      {send.phase === "sent" ? <div className="message-broadcast-outcome" role="status">
        <div className="message-broadcast-outcome-heading"><CircleCheckBig size={17} aria-hidden="true" /><div><h3>Broadcast verified</h3><p>{send.result.acceptedCount?.toLocaleString()} of {send.result.recipientCount.toLocaleString()} recipients accepted this message{send.result.failedCount ? ` · ${send.result.failedCount.toLocaleString()} could not be confirmed` : ""}.</p></div></div>
        <p className="message-broadcast-outcome-meta">Verified {formatTimestampUtc(send.result.checkedAt)} UTC{send.result.broadcastId ? ` · broadcast ${send.result.broadcastId}` : ""}</p>
        {Boolean(send.result.failedCount) && <p className="message-broadcast-warning"><AlertTriangle size={14} aria-hidden="true" />Some recipients could not be confirmed. Review the account message history before sending the same text again.</p>}
        <div className="message-broadcast-read-actions"><Button size="sm" variant="outline" onClick={reset}><Trash2 size={14} aria-hidden="true" />Start another broadcast</Button></div>
      </div> : send.phase === "unconfirmed" ? <div className="message-broadcast-outcome is-uncertain" role="alert">
        <div className="message-broadcast-outcome-heading"><AlertTriangle size={17} aria-hidden="true" /><div><h3>Outcome not confirmed</h3><p>The upstream result could not be verified. Do not retry automatically — refresh the account message history and confirm what was delivered.</p></div></div>
        <div className="message-broadcast-read-actions"><Button size="sm" variant="outline" onClick={reset}><RefreshCw size={14} aria-hidden="true" />Start over</Button></div>
      </div> : preview && reviewedAudienceKey.current === audienceKey ? <section className="message-review message-broadcast-review" aria-label="Review broadcast before sending">
        <div className="message-review-heading"><ShieldCheck size={18} aria-hidden="true" /><div><h3 ref={reviewHeading} tabIndex={-1}>Reviewed broadcast</h3><p>{preview.recipientCount.toLocaleString()} selected {preview.recipientCount === 1 ? "recipient" : "recipients"} are bound to this exact text in a single-use review. No wallet signature or transaction is involved.</p></div></div>
        <blockquote>{reviewedText.current}</blockquote>
        <p className="message-review-meta">{preview.messageLength.toLocaleString()} characters · {LICENSE_BROADCAST_AUDIENCES.find(option => option.id === preview.audience.id)?.label ?? "Selected audience"} · reviewed {preview.counts.excluded.toLocaleString()} excluded · review expires {formatTimestampUtc(preview.expiresAt)} UTC</p>
        <div className="message-review-actions"><Button disabled={sending} onClick={event => { confirmTrigger.current = event.currentTarget; setConfirmed(false); setConfirmationOpen(true); }}><ShieldCheck size={14} aria-hidden="true" />Continue to final confirmation</Button><Button variant="ghost" disabled={sending} onClick={() => { setPreview(null); setConfirmed(false); }}>Back to editing</Button></div>
        {confirmationOpen && <dialog ref={confirmDialog} aria-label="Confirm broadcast" className="message-confirm-dialog w-[min(620px,92vw)] rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-5 text-[var(--text-muted)] shadow-2xl backdrop:bg-black/60" onCancel={event => { event.preventDefault(); closeConfirmation(true); }} onClose={() => { setConfirmationOpen(false); setConfirmed(false); }}>
          <div className="grid gap-3">
            <div className="message-review-heading"><ShieldCheck size={18} aria-hidden="true" /><div><h3>Confirm broadcast</h3><p>{preview.recipientCount.toLocaleString()} selected {preview.recipientCount === 1 ? "recipient" : "recipients"} are bound to this exact text and the completed server audience check. Refresh the audience if its eligibility has changed.</p></div></div>
            <blockquote>{reviewedText.current}</blockquote>
            <p className="message-review-meta">{preview.messageLength.toLocaleString()} characters · {LICENSE_BROADCAST_AUDIENCES.find(option => option.id === preview.audience.id)?.label ?? "Selected audience"} · {preview.counts.excluded.toLocaleString()} excluded · review expires {formatTimestampUtc(preview.expiresAt)} UTC</p>
            {preview.liveAccepted ? <>
              <label className="message-confirm-label"><input ref={confirmCheckbox} aria-label="Confirm exact broadcast message" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>I confirm this exact message is the text this broadcast will deliver to every selected recipient.</span></label>
              <div className="message-review-actions"><Button disabled={sending || !confirmed} onClick={() => void sendConfirmed()}>{sending ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}{sending ? "Submitting broadcast…" : `Submit broadcast to ${preview.recipientCount.toLocaleString()}`}</Button><Button variant="ghost" disabled={sending} onClick={() => closeConfirmation(false)}>Cancel</Button></div>
            </> : <>
              <p className="message-gated-note">Delivery is disabled: NodeHub resolved the audience and bound this exact text to a single-use review, but no accepted provider command can send to a whole audience yet. Nothing has been sent, and nothing sends from this review. To reach an operator now, open their conversation and message them individually.</p>
              <div className="message-review-actions"><Button variant="outline" disabled><LockKeyhole size={14} aria-hidden="true" />Delivery unavailable</Button><Button variant="ghost" disabled={sending} onClick={() => closeConfirmation(true)}>Back to editing</Button></div>
            </>}
          </div>
        </dialog>}
      </section> : <div className="message-composer message-broadcast-composer">
        <div className="message-composer-heading"><div><label className="block text-sm font-medium text-[var(--text-strong)]" htmlFor="broadcast-message">Broadcast message</label><p className="panel-note mt-1">One text for every selected recipient. Review it before anything is submitted.</p></div><div className="message-composer-heading-actions">{recipients > 0 && <span className="message-broadcast-draft-status"><Users size={13} aria-hidden="true" />{recipients.toLocaleString()} selected</span>}</div></div>
        <textarea ref={composer} id="broadcast-message" name="broadcast-message" autoComplete="off" aria-describedby="broadcast-message-help" className="ui-field message-composer-input" maxLength={MAX_BROADCAST_LENGTH} disabled={sending || !complete} placeholder={complete ? "Write the message every selected recipient will receive…" : "Resolve a complete audience before writing"} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void review(); } }} value={draft} onChange={event => { setDraft(event.target.value); setNotice(""); }} />
        {data && data.coverage.state === "complete" && data.counts.eligible === 0 && <p className="message-broadcast-warning" role="status"><Info size={14} aria-hidden="true" />Nothing to broadcast: no license in this account qualifies for the selected audience.</p>}
        {data && !complete && <p className="message-broadcast-warning" role="status"><AlertTriangle size={14} aria-hidden="true" />Review stays disabled while the audience is incomplete, so a broadcast can never target a list this page does not show.</p>}
        <div className="message-composer-footer"><p id="broadcast-message-help" className="panel-note">{draft.length.toLocaleString()}/{MAX_BROADCAST_LENGTH.toLocaleString()} · Ctrl/⌘ + Enter to review</p><Button size="sm" disabled={!canReview} onClick={() => void review()}>{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}{busy ? "Preparing review…" : "Review broadcast"}</Button></div>
      </div>}

      {notice && <p role="alert" className="message-broadcast-notice">{notice}</p>}
      <p className="message-target-boundary">NodeHub checks eligibility across your account on the server and binds the completed audience check to your exact text. Refresh the audience if eligibility changes. Delivery through this dashboard stays disabled until the provider's mass-send contract is accepted; nothing is scheduled and nothing sends without an accepted command.</p>
    </CardContent>
  </Card>;
}
