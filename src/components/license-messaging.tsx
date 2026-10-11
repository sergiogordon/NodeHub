import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Copy, FileText, LoaderCircle, LockKeyhole, MessageSquare, RefreshCw, Search, Send, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import { sendReviewedLicenseMessage, createSupportRun, getSupportRun, submitSupportRunFeedback, recordSupportRunCopy, getLicenseMessageAssist, getLicenseMessaging, LicenseMessagingError, licenseMessagingErrorMessage, type SupportRun, type LicenseMessage, type LicenseMessagingData, type MessageAssistEscalation, type MessageAssistEscalationFact, type MessageAssistItem } from "../lib/bff-client";
import { formatDate, formatTimestampUtc, formatRewards } from "../lib/reward-format";
import { supportRunAttempts } from "../lib/support-run-attempts";
import type { SupportDataView } from "../lib/support-data";
import { acceptMessageDeliveryReceipt, listMessageTemplates, readMessageDraftSnapshot, writeMessageDraftSnapshot, messageDraftStorageKey, type DraftProvenance, removeMessageTemplate, renderMessageTemplate, saveMessageTemplate, type MessageTemplate } from "../lib/message-templates";
import { operatorContextHref } from "../lib/operator-context";
import { createLicenseRouteRef } from "../lib/navigation";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { SupportRunDiagnostics } from "./support-run-diagnostics";
import { readMessageBatchEdit, writeMessageBatchEdit, clearMessageBatchEdit } from '../lib/message-batch-edit';
import { supportToneIssues } from "../lib/support-run-diagnostics";

function reasonLabel(reason: string) {
  const labels: Record<string, string> = {
    OK: "Eligible to message",
    MY_OPT_IN_REQUIRED: "Your messaging opt-in is required",
    THEIR_OPT_IN_REQUIRED: "The ULO has disabled messaging",
    BLOCKED_BY_ME: "You blocked this conversation",
    BLOCKED_BY_THEM: "The ULO blocked this conversation",
    NO_ACTIVE_LEASE: "No active lease",
    HISTORICAL_CONVERSATION: "Previous lease conversation · read only",
    UNO_USER_NOT_FOUND: "ULO contact not found",
  };
  return labels[reason] ?? reason.replaceAll("_", " ").toLocaleLowerCase();
}

function errorText(error: unknown) {
  return licenseMessagingErrorMessage(error instanceof LicenseMessagingError ? error.code : "MESSAGING_REQUEST_FAILED");
}

function shortLicenseId(value: string) {
  return value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
}

function supportFailureText(code: string) {
  const reasons: Record<string, string> = {
    SUPPORT_RUN_PILOT_LIMIT: "The approved AI suggested replies pilot has reached its total run limit. Your text is kept. Continue editing manually; an administrator must review any extension.",
    OWNER_BETA_PAUSED: "Beta drafting is paused. Start a test session in Settings to generate a reply. Your text is kept.",
    OWNER_BETA_TESTING_CHANGED: "The beta testing session changed during drafting. Your text is kept. Refresh the testing state in Settings before trying again.",
    OWNER_BETA_TESTING_UNAVAILABLE: "Beta testing permission could not be verified. Your text is kept; drafting is blocked until the testing state is available.",
    SUPPORT_RUN_DAILY_LIMIT: "Today's AI suggested replies run limit has been reached. Your text is kept. Continue editing manually or try on another day.",
    SUPPORT_WINDOW_INCOMPLETE: "The provider's latest 100 messages do not cover the full requested conversation window. Your text is kept. Review the complete conversation in Unetwork and continue editing manually.",
    SUPPORT_WINDOW_TOO_LARGE: "The requested conversation window exceeds the safe message limit. Your text is kept. Review the complete conversation in Unetwork and continue editing manually.",
    SUPPORT_CONTEXT_TOO_LARGE: "The requested conversation window exceeds the safe text limit. Your text is kept. Review the complete conversation in Unetwork and continue editing manually.",
    MODEL_INPUT_TOO_LARGE: "The conversation exceeds the safe input limit for AI suggested replies. Your text is kept. Review it in Unetwork and continue editing manually.",
    SUPPORT_RUN_TIMEOUT: "Reply preparation outlasted this page's wait. The server may still finish. Try Suggest reply again to retrieve the same run; your text is kept.",
    RUN_IN_PROGRESS: "Your existing reply run has not completed. Retry to retrieve that same run. If it stays unavailable, continue editing manually and ask an administrator to check it.",
    SUPPORT_RUN_INTERRUPTED: "Reply preparation was interrupted. This run will not resume or use another model call on retry. Review the conversation manually; an administrator can check the reserved run.",
    MODEL_UNGROUNDED_CLAIM: "AI suggested replies could not verify the sources for every part of this reply. Review the conversation and current support guidance manually.",
    SUPPORT_RUN_RECOVERY_LIMIT: "Several prior requests have no confirmed result. Continue editing manually and ask an administrator to check them before starting more runs.",
  };
  return reasons[code] ?? `Reply preparation failed (${code}). Your text is kept. Try Suggest reply again.`;
}

function SupportFacts({ data }: { data: SupportDataView }) {
  const daily = data.dailyLicense;
  const kyc = data.ownerAccount.kyc;
  const withdrawals = data.ownerAccount.withdrawals;
  const latest = withdrawals.value?.[0];
  return <details className="message-assist-panel">
    <summary>Provider support facts</summary>
    <p className="panel-note">Conversation context: last {data.conversationWindow.hours} hours. Provider facts retain their own dated measurement periods.</p>
    <p><strong>Selected license, signed-in UNO view</strong></p>
    {daily.state === "available" && daily.value?.length ? <ul>{daily.value.map(row => <li key={row.date}>{row.date}: uptime {row.uptime === null ? "Unknown" : `${(row.uptime * 100).toFixed(2)}%`}; recorded rewards {formatRewards(row.rewardMicros)} reward units; {row.allocationCount} allocations. Recorded task categories: {row.recordedTaskBuckets.length ? row.recordedTaskBuckets.join(", ") : "none returned"}.</li>)}</ul> : <p>Daily uptime and rewards: {daily.state === "available" ? "No rows returned for this period." : "Unknown; the provider read was unavailable."}</p>}
    <p className="panel-note">Calendar-day records in UTC; today's record may be partial. These reward aggregates do not establish the ULO's earnings or total license rewards, and are not attributed to this participant or lease. Task categories record prior activity; open task inventory remains unknown.</p>
    <p className="panel-note">Source: {daily.source}; read {formatTimestampUtc(daily.readAt)} UTC.</p>
    <p><strong>Your UNO account</strong> (operator view only)</p>
    <p>KYC: {kyc.value?.status ?? (kyc.value?.isVerified === true ? "Verified" : kyc.value?.isVerified === false ? "Not verified" : "Unknown")}. {kyc.value?.updatedAt ? `Record updated ${formatTimestampUtc(kyc.value.updatedAt)} UTC.` : "Record update time unknown."}</p>
    <p>Latest returned withdrawal: {latest ? `${latest.status}, ${formatRewards(latest.amountMicros)} reward units, requested ${formatTimestampUtc(latest.requestedAt)} UTC.` : withdrawals.state === "available" ? "No records returned." : "Unknown; the provider read was unavailable."} {withdrawals.historyPartial && "History is limited to the latest 20 returned records."}</p>
    <p className="panel-note">KYC source: {kyc.source}; read {formatTimestampUtc(kyc.readAt)} UTC. Withdrawal source: {withdrawals.source}; read {formatTimestampUtc(withdrawals.readAt)} UTC. These owner-account values are excluded from AI suggested replies input.</p>
    <p><strong>ULO account</strong>: earnings, KYC, withdrawals and open task inventory are unknown. Authorized provider reads do not expose those customer account facts.</p>
  </details>;
}

const ESCALATION_FACT_REQUESTS: Record<MessageAssistEscalationFact, string> = {
  account_email: "the email address on the Unetwork account",
  license_id: "the license ID",
  device_or_app_version: "the device and app version",
  country_or_carrier: "the country and carrier",
  issue_start: "the date the issue started",
  steps_attempted: "the steps already attempted",
  screenshot_or_transaction_reference: "a screenshot or transaction reference",
};

function escalationFactLabel(fact: MessageAssistEscalationFact) {
  return ESCALATION_FACT_REQUESTS[fact];
}

// The ULO owns the Unetwork account, so the escalation note is addressed to
// them and asks them to contact official support. It never claims NodeHub sent
// anything on their behalf.
function escalationDraft(context: { alias: string; licenseId: string }, escalation: MessageAssistEscalation) {
  const requested = escalation.requestedFacts.map(escalationFactLabel);
  const verified = escalation.verifiedFacts.length > 0
    ? `On our side we can see: ${escalation.verifiedFacts.map(fact => `${fact.label}: ${fact.value}`).join("; ")}.\n\n`
    : "";
  const include = requested.length > 0 ? `When you write to them, please include:\n${requested.map(fact => `- ${fact}`).join("\n")}\n\n` : "";
  return `Hi, thanks for the detail on ${context.alias} (${context.licenseId}).\n\n`
    + "This looks like something Unetwork's own support team needs to check, because the account records sit on their side and I can't correct them from here.\n\n"
    + verified
    + include
    + `Please send it to ${escalation.destination}, with the date you first noticed it and anything you have already tried. `
    + "I'll keep tracking this license from my side. Nothing has been sent to Unetwork yet.";
}

function suggestedText(assist: MessageAssistItem | null | undefined, context: { alias: string; licenseId: string }) {
  if (assist?.state === "escalation" && assist.escalation?.recommended) return escalationDraft(context, assist.escalation);
  return assist?.state === "ready" || assist?.state === "hold" ? assist.draft : null;
}

function MessageAssistPanel({ resource, context, draft, onRefresh, onUseDraft }: {
  resource: Resource<MessageAssistItem>;
  context: { alias: string; licenseId: string };
  draft: string;
  onRefresh: () => void;
  onUseDraft: (draft: string) => void;
}) {
  const assist = resource.data;
  const error = resource.error || resource.refreshError;
  const preparing = resource.loading || resource.refreshing;
  const suggestion = suggestedText(assist, context);
  const warning = assist?.reasonCode === "LICENSE_FLAGGED"
    ? "Flagged license. Check the flag and conversation before using this reply."
    : assist?.state === "escalation" ? "This issue needs Unetwork support. Review the suggested referral before using it."
      : assist && !suggestion ? assist.summary : null;
  return <div className="message-reply-context" aria-label="Reply assistance">
    {preparing && <p role="status" className="message-assist-loading"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Preparing your reply…</p>}
    {error && <div role="alert" className="message-inline-error"><span>{error}</span><Button size="sm" variant="outline" disabled={preparing} onClick={onRefresh}>Retry suggestion</Button></div>}
    {warning && <p role="note" className="message-reply-warning"><AlertTriangle size={15} aria-hidden="true" />{warning}</p>}
    {suggestion && suggestion.trim() !== draft.trim() && !preparing && !error && <details className="message-optional-details">
      <summary>Suggested alternative</summary><blockquote className="message-assist-draft">{suggestion}</blockquote>
      <Button size="sm" variant="outline" onClick={() => onUseDraft(suggestion)}>{draft.trim() ? "Replace with suggestion" : "Use suggestion"}</Button>
    </details>}
    {assist && <details className="message-optional-details message-reply-evidence"><summary>Reply context</summary>
      <p>{assist.summary}</p>
      <dl className="message-assist-evidence">{assist.evidence.map(item => <div key={item.label + item.value}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
      <ul>{assist.limitations.map(item => <li key={item}>{item}</li>)}</ul>
    </details>}
  </div>;
}

function messageIsUnread(message: LicenseMessage) {
  return !message.isMine && message.readState === "unread";
}

function MessageList({ conversation, query, unreadOnly, onQueryChange, onUnreadOnlyChange }: {
  conversation: NonNullable<LicenseMessagingData["conversation"]>;
  query: string;
  unreadOnly: boolean;
  onQueryChange: (value: string) => void;
  onUnreadOnlyChange: (value: boolean) => void;
}) {
  const latestMessage = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const initialScrollDone = useRef(false);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  // The BFF normalizes chronological order without losing timestamp precision.
  const orderedMessages = conversation.messages;
  const visibleMessages = useMemo(() => orderedMessages.filter(message => {
    const matchesText = !normalizedQuery || message.body.toLocaleLowerCase().includes(normalizedQuery);
    return matchesText && (!unreadOnly || messageIsUnread(message));
  }), [orderedMessages, normalizedQuery, unreadOnly]);
  useEffect(() => {
    if (initialScrollDone.current || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
    initialScrollDone.current = true;
  }, [visibleMessages.length]);
  const knownUnread = conversation.unreadCount;
  const visibleLabel = `${visibleMessages.length.toLocaleString()} of ${conversation.messages.length.toLocaleString()} returned`;
  const latestReturnedId = orderedMessages.at(-1)?.id ?? null;
  const canJumpToLatest = Boolean(latestReturnedId && visibleMessages.at(-1)?.id === latestReturnedId);

  return <section className="message-thread" aria-label="Message history">
    <details className="message-history-tools"><summary>Search conversation</summary><div className="message-thread-toolbar">
      <label className="message-search-field">
        <span className="sr-only">Search messages in this conversation</span>
        <Input name="message-search" autoComplete="off" aria-label="Search messages in this conversation" type="search" placeholder="Search this conversation" value={query} onChange={event => onQueryChange(event.target.value)} />
        <Search size={15} aria-hidden="true" />
      </label>
      <div className="message-thread-actions">
        <Button size="sm" variant={unreadOnly ? "default" : "outline"} aria-pressed={unreadOnly} onClick={() => onUnreadOnlyChange(!unreadOnly)}>
          {knownUnread === null ? "Unread" : `${knownUnread.toLocaleString()} unread`}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => latestMessage.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "nearest" })} disabled={!canJumpToLatest} title={conversation.messages.length > 0 && !canJumpToLatest ? "Clear the active filters to jump to the latest returned message" : undefined}>
          Jump to latest
        </Button>
      </div>
    </div>
    </details><div className="message-thread-meta" aria-live="polite">
      <span>{visibleLabel}</span>
      <span>{knownUnread === null ? "Unread state not fully reported" : `${knownUnread.toLocaleString()} unread from ULO`}</span>
    </div>
    {conversation.messages.length === 0 ? <div className="message-thread-empty">No messages have been returned for this conversation.</div> : visibleMessages.length === 0 ? <div className="message-thread-empty">No messages match the current {unreadOnly ? "unread filter" : "search"}. <Button variant="ghost" size="sm" onClick={() => { onQueryChange(""); onUnreadOnlyChange(false); }}>Clear filters</Button></div> : <div ref={listRef} className="message-thread-list" aria-label="Messages with ULO">
      {visibleMessages.map(message => <article ref={message.id === latestReturnedId ? latestMessage : undefined} key={message.id} className={`message-bubble ${message.isMine ? "is-mine" : "is-theirs"} ${messageIsUnread(message) ? "is-unread" : ""}`}>
        <div className="message-bubble-meta"><span>{message.isMine ? "You" : "ULO"}{messageIsUnread(message) && <span className="message-unread-label">Unread</span>}{message.readState === "unknown" && <span className="message-unknown-label">Read state unavailable</span>}</span><time dateTime={message.sentAt}>{formatTimestampUtc(message.sentAt)} UTC</time></div>
        <p>{message.body}</p>
        {message.readState === "read" && message.readAt && <p className="message-read-at">Read {formatTimestampUtc(message.readAt)} UTC</p>}
      </article>)}
    </div>}
    {conversation.hasMore === true && <p className="message-thread-boundary">Showing the latest {conversation.messages.length.toLocaleString()} messages. Earlier history is available in the Unetwork portal.</p>}
  </section>;
}

function TemplateTools({ identity, draft, templates, onTemplatesChange, onInsert, onNotice }: { identity: string; draft: string; templates: MessageTemplate[]; onTemplatesChange: (templates: MessageTemplate[]) => void; onInsert: (template: MessageTemplate) => void; onNotice: (value: string) => void }) {
  const [selectedId, setSelectedId] = useState("");
  const [replacement, setReplacement] = useState<MessageTemplate | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [manageOpen, setManageOpen] = useState(false);
  const customTemplates = templates.filter(template => !template.starter);
  const save = () => {
    const template = saveMessageTemplate(identity, templateName, draft);
    if (!template) { onNotice("Add a template name and a non-empty message before saving."); return; }
    onTemplatesChange(listMessageTemplates(identity));
    setTemplateName("");
    setSaving(false);
    onNotice(`Saved “${template.name}” locally on this device.`);
  };
  const remove = (template: MessageTemplate) => {
    if (!removeMessageTemplate(identity, template.id)) return;
    onTemplatesChange(listMessageTemplates(identity));
    onNotice(`Removed “${template.name}” from local templates.`);
  };
  return <div className="message-template-tools" aria-label="Message templates">
    <div className="message-template-row">
      <label className="message-template-select"><span>Template</span><select aria-label="Insert message template" className="ui-select" value={selectedId} onChange={event => { const id = event.target.value; setSelectedId(""); const template = templates.find(candidate => candidate.id === id); if (template) { if (draft.trim()) setReplacement(template); else onInsert(template); } }}><option value="">Start from a template…</option>{templates.map(template => <option key={template.id} value={template.id}>{template.name}{template.starter ? " · starter" : ""}</option>)}</select></label>
      {!saving && <Button type="button" variant="ghost" size="sm" disabled={!draft.trim()} onClick={() => setSaving(true)}><FileText size={14} aria-hidden="true" />Save as template</Button>}
      {customTemplates.length > 0 && <Button type="button" variant="ghost" size="sm" aria-expanded={manageOpen} onClick={() => setManageOpen(value => !value)}>{manageOpen ? "Hide saved" : "Manage saved"}</Button>}
    </div>
    {replacement && <div className="message-template-confirm" role="alert"><p>Replace your current draft with “{replacement.name}”?</p><Button type="button" size="sm" onClick={() => { onInsert(replacement); setReplacement(null); }}>Replace draft</Button><Button type="button" size="sm" variant="ghost" onClick={() => setReplacement(null)}>Keep writing</Button></div>}
    {saving && <div className="message-template-save-row"><Input name="message-template-name" autoComplete="off" aria-label="Template name" autoFocus placeholder="Template name" maxLength={80} value={templateName} onChange={event => setTemplateName(event.target.value)} /><Button type="button" size="sm" onClick={save}>Save</Button><Button type="button" variant="ghost" size="icon" aria-label="Cancel saving template" onClick={() => { setSaving(false); setTemplateName(""); }}><X size={15} aria-hidden="true" /></Button></div>}
    {manageOpen && <div className="message-template-list">{customTemplates.map(template => <div key={template.id} className="message-template-item"><span>{template.name}</span>{deleteId === template.id && <><Button type="button" size="sm" variant="outline" onClick={() => { remove(template); setDeleteId(null); }}>Delete template</Button><Button type="button" size="sm" variant="ghost" onClick={() => setDeleteId(null)}>Cancel</Button></>}<Button type="button" variant="ghost" size="icon" aria-label={`Delete ${template.name} template`} onClick={() => setDeleteId(template.id)}><Trash2 size={14} aria-hidden="true" /></Button></div>)}</div>}
    <p className="message-template-note">Templates and drafts stay in this browser. Variables available: <code>{"{{alias}}"}</code>, <code>{"{{licenseId}}"}</code>, and <code>{"{{leaseEnd}}"}</code>.</p>
  </div>;
}

export function LicenseMessaging({ licenseId, conversationId, page, licenseAlias, identity, revision, onUnauthorized, autoAssist = false, preparedAssist, onSent, onBusyChange, initialSupportRun, initialDraft, onDraftChange }: HistoryContext & { licenseId: string; conversationId?: string; page: number; licenseAlias?: string | null; autoAssist?: boolean; preparedAssist?: MessageAssistItem; onSent?: () => void; onBusyChange?: (busy: boolean) => void; initialSupportRun?: SupportRun; initialDraft?: string; onDraftChange?: (draft: string) => void }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<(Resource<LicenseMessagingData> & { readEpoch: number }) | null>(null);
  const deliveryReadEpoch = useRef(0);
  const uncertainAfterRead = useRef<number | null>(null);
  const [draft, setDraft] = useState("");
  const [supportRun, setSupportRun] = useState<SupportRun | null>(null);
  const [draftProvenance, setDraftProvenance] = useState<DraftProvenance>({ origin: "manual" });
  const provenanceRef = useRef<DraftProvenance>({ origin: "manual" });
  const savedRaw = useRef<string | null>(null);
  const [savedReviewRequired, setSavedReviewRequired] = useState(false);
  const [localReview, setLocalReview] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreRetry, setRestoreRetry] = useState(0);
  const restoredContext = useRef<string | null>(null);
  const [storageConflict, setStorageConflict] = useState(false);
  const conflictRef = useRef(false);
  const setProvenance = useCallback((value: DraftProvenance) => { provenanceRef.current = value; setDraftProvenance(value); }, []);
  const modelProvenance = (run: SupportRun): DraftProvenance => ({ origin: "model", runId: run.runId, licenseId: run.licenseId, conversationRef: run.conversationRef, latestMessageId: run.latestMessageId });
  const restoredRun = useRef<string | null>(null);
  const notifyDraftReady = useRef(false);
  const suspendDraftNotifications = useRef(false);
  const onDraftChangeRef = useRef(onDraftChange); onDraftChangeRef.current = onDraftChange;
  const [modelBusy, setModelBusy] = useState(false);
  const [modelError, setModelError] = useState("");
  const modelPending = useRef<AbortController | null>(null);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [draftHydratedKey, setDraftHydratedKey] = useState("");
  const [draftStatus, setDraftStatus] = useState<"idle" | "saved">("idle");
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const processedReceipt = useRef("");
  const [notice, setNotice] = useState("");
  const [messageQuery, setMessageQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [assistRequested, setAssistRequested] = useState(false);
  const [assistRetry, setAssistRetry] = useState(0);
  const [assistResult, setAssistResult] = useState<Resource<MessageAssistItem> | null>(null);
  const [assistApplied, setAssistApplied] = useState(false);
  const requestedDraft = useRef<string | null>(null);
  const replaceGenerated = useRef(false);
  const autoPrepared = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  // The read identity stays stable across a manual refresh so `startResourceRead`
  // can hand back the last good snapshot while it revalidates and keep it on
  // screen if the refresh fails. `retry` only re-triggers the effect.
  const readIdentity = [identity, licenseId, conversationId, page, revision].join(":");
  const draftStorageKey = initialSupportRun ? `run/${initialSupportRun.runId}` : conversationId ? `thread/${conversationId}` : licenseId;
  const draftKey = `${identity}:${draftStorageKey}`;
  const markConflict = useCallback(() => { conflictRef.current = true; setStorageConflict(true); setLocalReview(""); }, []);
  const storageCurrent = () => {
    if (conflictRef.current || readMessageDraftSnapshot(identity, draftStorageKey).raw !== savedRaw.current) { markConflict(); return false; }
    return true;
  };
  const persistDraft = useCallback((body: string, provenance: DraftProvenance = provenanceRef.current) => {
    if (conflictRef.current) return false;
    const saved = writeMessageDraftSnapshot(identity, draftStorageKey, body, provenance, savedRaw.current);
    if (!saved.ok) { markConflict(); return false; }
    savedRaw.current = saved.raw; return true;
  }, [identity, draftStorageKey, markConflict]);
  const resultRef = useRef<Resource<LicenseMessagingData> | null>(null);
  resultRef.current = result;
  const assistRef = useRef<Resource<MessageAssistItem> | null>(null);
  assistRef.current = assistResult;
  const displayedAssist: Resource<MessageAssistItem> | null = assistRequested ? assistResult : preparedAssist?.licenseId === licenseId ? { identity: readIdentity, data: preparedAssist, loading: false, error: null, partial: false, missing: [] } : null;

  useEffect(() => {
    if (requestedDraft.current === null || !assistResult || assistResult.loading || assistResult.refreshing || assistResult.identity !== readIdentity) return;
    const original = requestedDraft.current;
    requestedDraft.current = null;
    const suggestion = assistResult.data;
    const text = suggestedText(suggestion, { alias: licenseAlias?.trim() || result?.data?.alias || "this license", licenseId });
    if (!assistResult.error && !assistResult.refreshError && text && draft === original && (!draft.trim() || replaceGenerated.current)) {
      setDraft(text);
      setAssistApplied(true);
      setDraftStatus("idle");
      setNotice("");
    } else {
      setNotice(assistResult.error || assistResult.refreshError || (text && draft !== original ? "Your edits are kept. A suggested alternative is available above the reply." : ""));
    }
  }, [assistResult, draft, readIdentity, licenseAlias, licenseId, result?.data?.alias]);

  useEffect(() => {
    const readEpoch = ++deliveryReadEpoch.current;
    return startResourceRead(readIdentity, signal => getLicenseMessaging(licenseId, page, undefined, signal, conversationId), value => setResult({ ...value, readEpoch }), onUnauthorized, { previous: resultRef.current });
  }, [readIdentity, retry, licenseId, conversationId, page, onUnauthorized]);
  useEffect(() => {
    if (!assistRequested) return;
    return startResourceRead(readIdentity, signal => getLicenseMessageAssist(licenseId, page, undefined, signal, conversationId), setAssistResult, onUnauthorized, { previous: assistRef.current });
  }, [readIdentity, assistRetry, assistRequested, licenseId, conversationId, page, onUnauthorized]);
  useEffect(() => {
    modelPending.current?.abort(); modelPending.current = null;
    uncertainAfterRead.current = null;
    setSupportRun(null); setModelBusy(false); setModelError("");
    setDraftHydratedKey("");
    requestedDraft.current = null;
    const saved = readMessageDraftSnapshot(identity, draftStorageKey);
    savedRaw.current = saved.raw; restoredContext.current = null; conflictRef.current = false; setStorageConflict(false);
    setProvenance(saved.provenance); setSavedReviewRequired(Boolean(saved.body)); setLocalReview(""); setRestoreError(""); setRestoreBusy(false);
    setDraft(saved.body);
    setDraftHydratedKey(draftKey);
    setTemplates(listMessageTemplates(identity));
    setBusy(false); setUncertain(false); setNotice(""); setMessageQuery(""); setUnreadOnly(false); setDraftStatus("idle"); setAssistRequested(false); setAssistRetry(0); setAssistResult(null); setAssistApplied(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [identity, draftStorageKey, draftKey, setProvenance]);
  useEffect(() => {
    const key = messageDraftStorageKey(identity, draftStorageKey);
    const changed = (event: StorageEvent) => { if ((event.key === key || event.key === null) && readMessageDraftSnapshot(identity, draftStorageKey).raw !== savedRaw.current) markConflict(); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [identity, draftStorageKey, markConflict]);
  useEffect(() => {
    if (initialSupportRun || draftProvenance.origin !== "model" || draftHydratedKey !== draftKey || result?.identity !== readIdentity || !result.data || result.loading || result.refreshing || result.error || result.refreshError || storageConflict) return;
    const recoveryKey = `${draftKey}:${draftProvenance.runId}:${result.readEpoch}:${restoreRetry}`;
    if (restoredContext.current === recoveryKey) return;
    const controller = new AbortController(), provenance = draftProvenance;
    setRestoreBusy(true); setRestoreError(""); setSupportRun(null);
    void getSupportRun(provenance.runId, undefined, controller.signal).then(run => {
      if (controller.signal.aborted) return;
      const latest = result.data?.conversation?.messages.at(-1);
      if (run.runId !== provenance.runId || run.licenseId !== licenseId || provenance.licenseId !== licenseId || run.conversationRef !== provenance.conversationRef || run.conversationRef !== result.data?.conversationRef || run.latestMessageId !== provenance.latestMessageId || run.latestMessageId !== latest?.id || latest?.isMine || run.availability !== "generated" || run.deliveryPermission === "prohibited") throw new LicenseMessagingError("SUPPORT_RUN_STALE_INPUT", 409);
      // Cached/server approval never substitutes for review in this restored editor.
      setSupportRun({ ...run, approvedAt: null }); setAssistApplied(latestDraft.current === run.customerDraft);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setRestoreError(errorText(error));
      if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized();
    }).finally(() => { if (!controller.signal.aborted) { restoredContext.current = recoveryKey; setRestoreBusy(false); } });
    return () => controller.abort();
  }, [draftProvenance, draftHydratedKey, draftKey, result, readIdentity, licenseId, initialSupportRun, restoreRetry, storageConflict, onUnauthorized]);
  useEffect(() => {
    if (!initialSupportRun || draftHydratedKey !== draftKey || result?.identity !== readIdentity || !result.data || result.loading || result.refreshing || result.error || result.refreshError) return;
    const latest = result.data.conversation?.messages.at(-1);
    const fresh = result.data.conversationRef === initialSupportRun.conversationRef && latest?.id === initialSupportRun.latestMessageId && !latest?.isMine;
    if (!fresh) {
      suspendDraftNotifications.current = true;
      setSupportRun({ ...initialSupportRun, customerDraft: null, finalReply: null, approvedAt: null, availability: "unavailable", deliveryPermission: "prohibited", reason: "SUPPORT_RUN_STALE_INPUT" });
      setDraft(""); setNotice("A newer reply invalidated this saved draft. Refresh the batch and review the current conversation.");
      restoredRun.current = initialSupportRun.runId;
      return;
    }
    if (restoredRun.current === initialSupportRun.runId) return;
    restoredRun.current = initialSupportRun.runId;
    notifyDraftReady.current = false; suspendDraftNotifications.current = false;
    setProvenance(modelProvenance(initialSupportRun)); setSupportRun({ ...initialSupportRun, approvedAt: null }); setDraft(readMessageBatchEdit(identity, initialSupportRun.runId) ?? initialDraft ?? initialSupportRun.finalReply ?? initialSupportRun.customerDraft ?? ""); setAssistApplied(true);
  }, [initialSupportRun, initialDraft, draftHydratedKey, draftKey, result, readIdentity, identity, draftStorageKey, setProvenance]);
  useEffect(() => {
    if (suspendDraftNotifications.current || draftHydratedKey !== draftKey || initialSupportRun && restoredRun.current !== initialSupportRun.runId) return;
    if (initialSupportRun && !notifyDraftReady.current) { notifyDraftReady.current = true; return; }
    if (initialSupportRun) writeMessageBatchEdit(identity, initialSupportRun.runId, draft);
    onDraftChangeRef.current?.(draft);
  }, [draft, draftHydratedKey, draftKey, initialSupportRun, identity]);
  useEffect(() => {
    if (!autoAssist || draftHydratedKey !== draftKey || result?.identity !== readIdentity || !result.data || result.data.replyAssist?.mode === "model" || result.loading || result.refreshing || result.error || result.refreshError || autoPrepared.current === draftKey) return;
    autoPrepared.current = draftKey;
    if (!result.data.eligibility.isEligible || result.data.conversation?.isArchived) return;
    const latest = result.data.conversation?.messages.at(-1);
    if (!latest || latest.isMine) return;
    // Saved text still needs fresh flag/consent context, but the result may
    // only fill an empty composer; it cannot replace the saved reply.
    requestedDraft.current = draft;
    replaceGenerated.current = false;
    setAssistRequested(true);
  }, [autoAssist, draft, draftHydratedKey, draftKey, result, readIdentity]);
  // Draft generation is abortable on navigation and its reserved run survives
  // re-entry. Only review/delivery and uncertain sends lock the parent view.
  useEffect(() => { onBusyChange?.(busy || uncertain); return () => onBusyChange?.(false); }, [busy, uncertain, onBusyChange]);
  useEffect(() => () => { pending.current?.abort(); modelPending.current?.abort(); }, []);
  useEffect(() => {
    if (draftHydratedKey !== draftKey || busy || uncertain) return;
    const timer = window.setTimeout(() => { if (latestDraft.current === draft && provenanceRef.current === draftProvenance && persistDraft(draft, draftProvenance)) setDraftStatus(draft ? "saved" : "idle"); }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, draftHydratedKey, draftKey, busy, uncertain, draftProvenance, persistDraft]);
  // Track the newest hydrated draft per key so leaving a conversation cannot
  // drop text the 250ms debounce has not written yet. Only a hydrated value is
  // ever queued: the previous render's value would otherwise be written back
  // after a verified send clears the draft, resurrecting a sent message.
  const draftFlush = useRef<{ identity: string; licenseId: string; value: string; provenance: DraftProvenance; expectedRaw: string | null } | null>(null);
  useEffect(() => {
    draftFlush.current = draftHydratedKey === draftKey ? { identity, licenseId: draftStorageKey, value: draft, provenance: draftProvenance, expectedRaw: savedRaw.current } : null;
  }, [draft, draftHydratedKey, draftKey, identity, draftStorageKey, draftProvenance]);
  useEffect(() => () => {
    const queued = draftFlush.current;
    draftFlush.current = null;
    if (queued && !conflictRef.current) writeMessageDraftSnapshot(queued.identity, queued.licenseId, queued.value, queued.provenance, queued.expectedRaw);
  }, [draftKey]);

  useEffect(() => {
    const snapshot = result?.identity === readIdentity ? result.data : null;
    // A pre-dispatch snapshot (or an old successful receipt) cannot reconcile
    // a later unknown send. Only a read started after that outcome may do so.
    if (uncertainAfterRead.current !== null && (!result || result.readEpoch <= uncertainAfterRead.current)) return;
    if (!result?.loading && !result?.refreshing && !result?.error && !result?.refreshError && typeof snapshot?.deliveryUnconfirmed === "boolean") {
      setUncertain(snapshot.deliveryUnconfirmed);
      if (!snapshot.deliveryUnconfirmed) uncertainAfterRead.current = null;
    }
    const receipt = snapshot?.deliveryReceipt;
    if (!receipt || snapshot?.deliveryUnconfirmed === true || result?.loading || result?.refreshing || result?.error || result?.refreshError || draftHydratedKey !== draftKey) return;
    const key = `${draftKey}:${receipt.messageId}`;
    if (processedReceipt.current === key) return;
    processedReceipt.current = key;
    if (!acceptMessageDeliveryReceipt(identity, draftStorageKey, receipt.messageId)) return;
    setUncertain(false);
    if (draft.trim() === receipt.body) { suspendDraftNotifications.current = true; if (initialSupportRun) clearMessageBatchEdit(identity, initialSupportRun.runId); setDraft(""); persistDraft("", { origin: "manual" }); setProvenance({ origin: "manual" }); setSavedReviewRequired(false); setSupportRun(null); setAssistApplied(false); }
    setNotice(`Message sent and verified with Unetwork at ${formatTimestampUtc(receipt.sentAt)} UTC.`);
    onSent?.();
  }, [result, readIdentity, draftHydratedKey, draftKey, draft, identity, draftStorageKey, onSent, initialSupportRun, setProvenance, persistDraft]);

  const current = result?.identity === readIdentity ? result : null;
  if (!current || (current.loading && !current.data)) return <Card aria-busy="true"><CardContent className="flex items-center gap-2 p-5 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading license messaging…</CardContent></Card>;
  if (current.error && !current.data) return <Card className="state-callout"><CardHeader><CardTitle>Messages with ULO</CardTitle></CardHeader><CardContent><p role="alert" className="text-sm">{current.error}</p>{current.errorCode && <details className="message-diagnostics"><summary>Diagnostic details</summary><code>{current.errorCode}</code>{current.requestId && <p>Request: <code>{current.requestId}</code></p>}</details>}<Button className="mt-4" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Try again</Button></CardContent></Card>;
  const data = current.data;
  if (!data) return null;
  const conversation = data.conversation;
  const deliveryUnconfirmed = uncertain || data.deliveryUnconfirmed === true;
  const eligible = data.eligibility.isEligible && !conversation?.isArchived && !deliveryUnconfirmed;
  const sendingEnabled = data.sendingEnabled === true && (!supportRun || supportRun.availability !== 'generated' || supportRun.deliveryPermission === "manual_send");
  const preparingReply = modelBusy || !!modelPending.current || !!assistResult?.loading || !!assistResult?.refreshing;
  const modelDraft = draftProvenance.origin === "model" || !!initialSupportRun || supportRun?.availability === "generated";
  const runCurrent = supportRun?.availability === "generated" && supportRun.conversationRef === data.conversationRef && supportRun.latestMessageId === conversation?.messages.at(-1)?.id && !conversation?.messages.at(-1)?.isMine;
  const localReviewKey = `${readIdentity}:${current.readEpoch}:${draft}`;
  const approvedDraft = modelDraft ? !!runCurrent && !!supportRun?.approvedAt && supportRun.finalReply === draft.trim() && supportRun.decision !== "rejected"
    : draftProvenance.origin !== "unresolved" && (!savedReviewRequired || localReview === localReviewKey);
  const reviewBlocked = storageConflict || restoreBusy || draftProvenance.origin === "unresolved" || modelDraft && !runCurrent;
  const actionDisabled = busy || preparingReply || reviewBlocked || !draft.trim() || !eligible || !!current.refreshing || !!current.refreshError;
  const archived = conversation?.isArchived === true;
  const displayAlias = licenseAlias?.trim() || data.alias || "this license";
  const refreshConversation = () => { if (busy) return; setRetry(value => value + 1); };
  const templateContext = { alias: displayAlias, licenseId, leaseEnd: formatDate(data.lease.endAt) };
  // A refresh keeps the last draft context on screen while it revalidates.
  const requestModelDraft = async () => {
    if (busy || modelPending.current || !data.conversationRef || !storageCurrent()) return;
    const controller = new AbortController(); modelPending.current = controller;
    const original = draft; const replace = assistApplied;
    const selection = { identity, licenseId, conversationRef: data.conversationRef, latestMessageId: conversation?.messages.at(-1)?.id ?? null };
    setModelBusy(true); setModelError("");
    try {
      const idempotencyKey = await supportRunAttempts.reserve(selection);
      if (controller.signal.aborted) return;
      const run = await createSupportRun({ licenseId, conversationId: data.conversationRef, idempotencyKey, expectedLatestMessageId: conversation?.messages.at(-1)?.id }, controller.signal);
      if (controller.signal.aborted) return;
      if (run.licenseId !== licenseId || run.conversationRef !== data.conversationRef || run.latestMessageId !== conversation?.messages.at(-1)?.id) throw new LicenseMessagingError("SUPPORT_RUN_RESULT_INVALID", 502);
      if (run.reason !== "RUN_IN_PROGRESS") await supportRunAttempts.complete(selection, idempotencyKey);
      if (controller.signal.aborted) return;
      if (run.customerDraft) {
        const provenance = modelProvenance(run);
        const text = latestDraft.current === original && (!original.trim() || replace) ? run.customerDraft : latestDraft.current;
        if (!persistDraft(text, provenance)) return;
        // The just-returned run is already verified for this read. Only a
        // subsequent hydration, refresh or explicit retry needs another GET.
        restoredContext.current = `${draftKey}:${run.runId}:${current.readEpoch}:${restoreRetry}`;
        setProvenance(provenance);
      }
      setSupportRun({ ...run, approvedAt: null });
      if (run.customerDraft && latestDraft.current === original && (!original.trim() || replace)) { setDraft(run.customerDraft); setAssistApplied(true); setDraftStatus("idle"); }
      else if (run.customerDraft) setNotice("Your edits are kept. Review the suggested alternative above.");
    } catch (error) {
      if (!controller.signal.aborted) {
        setModelError(error instanceof LicenseMessagingError ? error.code : error instanceof Error && error.message === "SUPPORT_RUN_RECOVERY_LIMIT" ? error.message : "SUPPORT_RUN_REQUEST_FAILED");
        if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized();
      }
    } finally { if (modelPending.current === controller) modelPending.current = null; if (!controller.signal.aborted) setModelBusy(false); }
  };
  const requestAssist = () => { if (busy || modelBusy) return; if (data.replyAssist?.mode === "model") { void requestModelDraft(); return; } requestedDraft.current = draft; replaceGenerated.current = assistApplied; setAssistRequested(true); setAssistRetry(value => value + 1); };
  const useAssistDraft = (value: string) => { if (busy) return; setSupportRun(previous => previous ? { ...previous, approvedAt: null } : previous); setLocalReview(""); setDraft(value); setAssistApplied(true); setDraftStatus("idle"); setNotice(""); composerRef.current?.focus(); };
  const approveReply = async () => {
    if (actionDisabled || !supportRun || pending.current || !storageCurrent()) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setNotice("");
    try {
      const reviewed = await submitSupportRunFeedback(supportRun.runId, draft.trim() === supportRun.customerDraft?.trim() ? "approved_unchanged" : "approved_edited", draft.trim(), controller.signal);
      if (!controller.signal.aborted) { setSupportRun(reviewed); setNotice("Draft approved and saved. Nothing has been sent."); }
    } catch (error) { if (!controller.signal.aborted) { setNotice(errorText(error)); if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized(); } }
    finally { if (pending.current === controller) pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  };
  const copyReply = async () => {
    if (actionDisabled || !approvedDraft || pending.current || requestedDraft.current !== null || !storageCurrent()) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setNotice("Checking the current conversation before copying…");
    let copied = false;
    try {
      // Copy requires the separate human approval above. Revalidate that exact
      // approved text before clipboard access: knowledge/consent or the thread
      // can change after approval. The later receipt checks again after copying.
      if (supportRun?.availability === 'generated') {
        await submitSupportRunFeedback(supportRun.runId, draft.trim() === supportRun.customerDraft?.trim() ? "approved_unchanged" : "approved_edited", draft.trim(), controller.signal);
      }
      if (controller.signal.aborted || !storageCurrent()) return;
      try {
        await navigator.clipboard.writeText(draft);
      } catch {
        // Manual selection is only a clipboard fallback, after server review.
        if (!controller.signal.aborted) {
          requestAnimationFrame(() => { if (!controller.signal.aborted) { composerRef.current?.focus(); composerRef.current?.select(); } });
          setNotice("Clipboard access is unavailable. Select your reply and copy it with Ctrl+C or ⌘C.");
        }
        return;
      }
      copied = true;
      if (controller.signal.aborted) return;
      setNotice("Copied to clipboard. Verifying the current review…");
      if (supportRun?.availability === 'generated') await recordSupportRunCopy(supportRun.runId, controller.signal);
      if (!controller.signal.aborted) setNotice("Copied. Paste your reply into Unetwork to send it. Your draft stays here.");
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice(copied ? `Your reply reached the clipboard, but its current review could not be verified. Do not use it until you refresh and review the conversation. ${errorText(error)}` : `Your reply was not approved for copying. ${errorText(error)}`);
        if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized();
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const sendReply = async () => {
    if (actionDisabled || !approvedDraft || pending.current || requestedDraft.current !== null || !sendingEnabled || !storageCurrent()) return;
    // This Send click is the human confirmation of the visible recipient and
    // edited text. Keep the server's bound preview and durable confirmation;
    // never dispatch from generation, a refresh, or a later model response.
    const text = draft;
    requestedDraft.current = null;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setNotice("");
    let dispatchRequested = false;
    try {
      const value = await sendReviewedLicenseMessage({ licenseId, page, body: text, supportRun, requireApproved: true, expectedDraftScope: data.draftScope, expectedLatestMessageId: conversation?.messages.at(-1)?.id ?? null }, { signal: controller.signal, onDispatch: () => { if (!storageCurrent()) throw new LicenseMessagingError("SUPPORT_RUN_STALE_INPUT", 409); dispatchRequested = true; } });
      if (controller.signal.aborted) return;
      if (value.state === "preview") {
        setResult(previous => previous?.data ? { ...previous, data: { ...previous.data, sendingEnabled: false } } : previous);
        setNotice("Sending is unavailable. Your reply stays saved here.");
      } else if (value.state === "verified") {
        uncertainAfterRead.current = null;
        if (latestDraft.current === text) {
          draftFlush.current = null; suspendDraftNotifications.current = true;
          if (initialSupportRun) clearMessageBatchEdit(identity, initialSupportRun.runId);
          setDraft(""); persistDraft("", { origin: "manual" }); setProvenance({ origin: "manual" }); setSavedReviewRequired(false);
          setSupportRun(null); setAssistApplied(false);
        }
        if (value.messageId) acceptMessageDeliveryReceipt(identity, draftStorageKey, value.messageId);
        setUncertain(false);
        setNotice(`Message sent and verified with Unetwork at ${formatTimestampUtc(value.sentAt)} UTC.`);
        setRetry(count => count + 1); onSent?.();
      } else {
        uncertainAfterRead.current = deliveryReadEpoch.current;
        setUncertain(true);
        setNotice("The upstream result could not be confirmed. Do not retry automatically; refresh the conversation and verify whether this exact message appears.");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (dispatchRequested) {
          uncertainAfterRead.current = deliveryReadEpoch.current;
          setUncertain(true);
          setNotice("The message result could not be confirmed. Do not retry automatically; refresh the conversation and verify whether this exact message appears.");
        } else setNotice(errorText(error));
        if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized();
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return <section className="message-conversation-content" aria-label={`Messages for ${licenseAlias || "selected license"}`}>
    <div className="message-conversation-body">
      {current.refreshing && !current.refreshError && <p role="status" className="state-callout p-3 text-sm">Refreshing this conversation. The last verified snapshot stays on screen until the new read lands.</p>}
      {current.refreshError && <div role="alert" className="state-callout state-callout-refresh p-3 text-sm"><span>{current.refreshError}</span><Button variant="outline" size="sm" disabled={current.refreshing} onClick={refreshConversation}><RefreshCw size={14} aria-hidden="true" />Refresh conversation</Button></div>}
      {current.partial && <p role="status" className="state-callout p-3 text-sm">Some messaging records were unavailable. NodeHub is showing only the records it could verify.</p>}
      <details className="message-optional-details"><summary>Conversation details</summary><Button variant="ghost" size="sm" disabled={busy || current.refreshing} onClick={refreshConversation}>Refresh conversation</Button><dl className="grid gap-3 sm:grid-cols-3"><div><dt className="metric-label">Operator</dt><dd className="mt-1 break-all text-sm font-medium text-[var(--text-strong)]">{displayAlias}</dd></div><div><dt className="metric-label">License</dt><dd className="mt-1 break-all font-mono text-xs text-[var(--text-strong)]">{shortLicenseId(licenseId)}</dd></div><div><dt className="metric-label">Messaging</dt><dd className="mt-1 text-sm font-medium text-[var(--text-strong)]">{eligible ? "Eligible" : reasonLabel(data.eligibility.reason)}</dd></div><div><dt className="metric-label">Lease ends</dt><dd className="mt-1 text-sm font-medium text-[var(--text-strong)]">{formatDate(data.lease.endAt)}</dd></div><div><dt className="metric-label">Conversation</dt><dd className="mt-1 text-sm font-medium text-[var(--text-strong)]">{conversation ? `${conversation.messages.length.toLocaleString()} returned` : "Not started"}{conversation?.unreadCount == null ? "" : conversation.unreadCount > 0 ? ` · ${conversation.unreadCount.toLocaleString()} unread` : " · none unread"}</dd></div><div><dt className="metric-label">Last update</dt><dd className="mt-1 text-sm font-medium text-[var(--text-strong)]">{formatTimestampUtc(conversation?.updatedAt)}</dd></div></dl>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs"><span className="metric-label">Quick links</span><a className="section-link" href={operatorContextHref("#/licenses", { licenseId: createLicenseRouteRef(identity, licenseId) })}>License detail <ArrowUpRight size={14} aria-hidden="true" /></a><a className="section-link" href={operatorContextHref("#/nodes", { licenseId: createLicenseRouteRef(identity, licenseId) })}>Node performance <ArrowUpRight size={14} aria-hidden="true" /></a><a className="section-link" href={operatorContextHref("#/trends", { licenseId: createLicenseRouteRef(identity, licenseId) })}>Reward history <ArrowUpRight size={14} aria-hidden="true" /></a></div></details>
      {archived && <p role="status" className="state-callout p-3 text-sm">Unetwork reports this conversation as archived. The returned history stays readable here; refresh before replying to confirm the thread is still open.</p>}
      {conversation ? <MessageList conversation={conversation} query={messageQuery} unreadOnly={unreadOnly} onQueryChange={setMessageQuery} onUnreadOnlyChange={setUnreadOnly} /> : <div className="flex items-start gap-3 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-inset)] p-5 text-sm"><LockKeyhole size={18} className="mt-0.5 shrink-0 text-[var(--text-subtle)]" aria-hidden="true" /><p className="leading-6 text-[var(--text-muted)]">No conversation has been returned for this active lease yet. If eligibility remains positive, the provider can create the lease conversation when the first message is accepted.</p></div>}
      {!eligible ? <div className="message-inline-error" role="note"><LockKeyhole size={17} aria-hidden="true" /><p>{deliveryUnconfirmed ? "Check the last send result before replying again. Refresh this conversation to verify it; do not resend the same reply." : reasonLabel(data.eligibility.reason)}</p></div>
        : <div className="message-composer">
            <div className="message-composer-heading">
              <label className="text-sm font-medium text-[var(--text-strong)]" htmlFor={`license-message-${licenseId}`}>Reply to {displayAlias}</label>
              <Button type="button" variant="ghost" size="sm" disabled={!!initialSupportRun || busy || modelBusy || assistResult?.loading || assistResult?.refreshing} onClick={requestAssist}><Sparkles size={14} aria-hidden="true" />{modelBusy || assistResult?.loading || assistResult?.refreshing ? "Preparing reply…" : assistApplied ? "Regenerate" : "Suggest reply"}</Button>
            </div>
            {!sendingEnabled && <p className="message-delivery-note">Sending from NodeHub is unavailable. Copy your reply to send it in Unetwork.</p>}
            {sendingEnabled && <p className="panel-note">Check the recipient and edit your reply here. Send delivers this exact text to {displayAlias}.</p>}
            <p className="panel-note">{data.replyAssist?.mode === "model" ? data.replyAssist.provider === "synthetic-support" ? "Synthetic support fixture · no model call" : "AI suggested replies support drafts · human review required" : "NodeHub policy drafts · AI suggested replies are not enabled"}</p>
            {storageConflict && <p role="alert">Another tab changed this saved draft. Your local text is kept, but approval and delivery are paused. Reopen this conversation to load the saved version.</p>}
            {restoreBusy && <p role="status">Restoring the saved AI draft for review…</p>}
            {(restoreError || draftProvenance.origin === "model" && !runCurrent && !restoreBusy) && <div role="alert"><p>Saved AI draft could not be verified. Your text is kept; copying and sending remain locked. {restoreError}</p><Button size="sm" variant="outline" onClick={() => setRestoreRetry(value => value + 1)}>Retry saved draft verification</Button></div>}
            {!modelDraft && savedReviewRequired && <p role="status">This saved text has no verified AI run attached. Review it against the current conversation and support guidance before approving it. Its original source remains unverified.</p>}
            {draftProvenance.origin === "unresolved" && <p role="alert">Saved draft provenance is invalid. Your text is kept; copying and sending are locked.</p>}
            {modelError && <p role="alert">{supportFailureText(modelError)}</p>}
            {supportRun && <div className="message-assist-panel" role="status">
              <p>{supportRun.availability === "generated" ? "Suggested reply ready for your review." : supportRun.availability === "no_reply" ? supportRun.reason === "NO_UNANSWERED_MESSAGE_IN_WINDOW" ? `No unanswered message in the last ${supportRun.historyWindow?.hours ?? 48} hours needs a reply.` : "The latest messages do not need a reply. Your text is kept." : "Reply draft unavailable. Review the current conversation before continuing."}</p>
              {supportRun.historyWindow && <p className="panel-note">Context: {formatTimestampUtc(supportRun.historyWindow.startAt)} to {formatTimestampUtc(supportRun.historyWindow.endAt)} UTC.</p>}
              {supportRun.provenance && <p className="panel-note">{[supportRun.provenance.provider, supportRun.provenance.modelVersion, supportRun.provenance.knowledgeVersion].filter(Boolean).join(" · ")}</p>}
              {supportRun.reason && !["NO_UNANSWERED_MESSAGE_IN_WINDOW", "NO_REPLY_NEEDED"].includes(supportRun.reason) && <p>{supportRun.reason === "MODEL_DATA_CONSENT_REQUIRED" ? "An administrator must approve the customer-context data use before AI suggested replies can draft." : supportRun.reason === "MODEL_BUDGET_APPROVAL_REQUIRED" ? "An administrator must approve the model budget before AI suggested replies can draft." : supportRun.reason === "MODEL_CREDENTIALS_MISSING" ? "AI suggested replies require approved server-side API access." : ["SUPPORT_CONTEXT_TOO_LARGE", "MODEL_INPUT_TOO_LARGE", "RUN_IN_PROGRESS", "SUPPORT_RUN_INTERRUPTED", "MODEL_UNGROUNDED_CLAIM"].includes(supportRun.reason) ? supportFailureText(supportRun.reason) : supportRun.reason.replaceAll("_", " ")}</p>}
              {supportRun.reviewReasons.includes("provider_flag") && <p>The provider flagged this license. Review its record and the conversation before replying.</p>}
              {supportRun.provenance?.toneCheck && <p className="panel-note">{supportToneIssues(supportRun.provenance.toneCheck).length ? `Tone needs your review: ${supportToneIssues(supportRun.provenance.toneCheck).join(", ")}. Edit as needed before approving the reply.` : "Tone reviewed: engaged, understanding, natural and personable."}</p>}
              {supportRun.customerDraft && draft !== supportRun.customerDraft && <><p className="whitespace-pre-wrap">{supportRun.customerDraft}</p><Button type="button" variant="outline" size="sm" disabled={busy || modelBusy} onClick={() => useAssistDraft(supportRun.customerDraft!)}>Use suggested draft</Button></>}
            </div>}
            {data.conversationRef && <SupportRunDiagnostics key={`${identity}:${licenseId}:${data.conversationRef}:${supportRun?.runId ?? ""}`} run={supportRun} licenseId={licenseId} conversationRef={data.conversationRef} />}
            {supportRun?.dataView && <SupportFacts data={supportRun.dataView} />}
            {displayedAssist && <MessageAssistPanel resource={displayedAssist} context={{ alias: displayAlias, licenseId }} draft={draft} onRefresh={requestAssist} onUseDraft={useAssistDraft} />}
            <textarea ref={composerRef} id={`license-message-${licenseId}`} name={`license-message-${licenseId}`} autoComplete="off" aria-describedby={`license-message-help-${licenseId}`} className="ui-field message-composer-input" maxLength={5000} disabled={busy || uncertain} placeholder="Write your reply…" onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (sendingEnabled) void sendReply(); else void copyReply(); } }} value={draft} onChange={event => { if (initialSupportRun) writeMessageBatchEdit(identity, initialSupportRun.runId, event.target.value); persistDraft(event.target.value); setSupportRun(previous => previous ? { ...previous, approvedAt: null } : previous); setDraft(event.target.value); setLocalReview(""); setAssistApplied(false); setDraftStatus("idle"); setNotice(""); }} />
            <div className="message-composer-footer">
              <p id={`license-message-help-${licenseId}`} className="panel-note">{draftStatus === "saved" ? "Saved · " : ""}{draft.length.toLocaleString()}/5,000</p>
              <div className="message-batch-actions">{!modelDraft && savedReviewRequired && <Button size="sm" variant="outline" disabled={actionDisabled || approvedDraft} onClick={() => { if (storageCurrent()) setLocalReview(localReviewKey); }}>{approvedDraft ? "Saved text reviewed" : "Approve saved text after review"}</Button>}{supportRun?.availability === "generated" && <Button size="sm" variant="outline" disabled={actionDisabled || approvedDraft} onClick={() => void approveReply()}>{approvedDraft ? "Approved" : "Approve draft"}</Button>}<Button size="sm" disabled={actionDisabled || !approvedDraft} onClick={() => { if (sendingEnabled) void sendReply(); else void copyReply(); }}>{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : sendingEnabled ? <Send size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{busy ? sendingEnabled ? "Sending and verifying…" : "Copying…" : sendingEnabled ? "Send" : "Copy reply"}</Button></div>
            </div>
            <details className="message-optional-details message-template-disclosure"><summary>Templates</summary><fieldset disabled={busy}><TemplateTools identity={identity} draft={draft} templates={templates} onTemplatesChange={setTemplates} onInsert={template => { if (busy) return; setSupportRun(previous => previous ? { ...previous, approvedAt: null } : previous); setLocalReview(""); setDraft(renderMessageTemplate(template.body, templateContext)); setAssistApplied(false); setDraftStatus("idle"); setNotice(""); }} onNotice={setNotice} /></fieldset></details>
          </div>}
      {deliveryUnconfirmed && <Button variant="outline" size="sm" disabled={busy} onClick={() => { setNotice(""); setRetry(value => value + 1); }}><CheckCircle2 size={14} aria-hidden="true" />Refresh and check current conversation</Button>}
      {notice && <p role="status" className="rounded-lg border border-[var(--border)] p-3 text-sm leading-5 text-[var(--text-muted)]">{notice}</p>}

    </div>
  </section>;
}
