import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Copy, FileText, Info, LoaderCircle, LockKeyhole, MessageSquare, RefreshCw, Search, Send, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import { confirmLicenseMessage, createSupportRun, getLicenseMessaging, getSupportRun, LicenseMessagingError, licenseMessagingErrorMessage, previewLicenseMessage, recordSupportRunCopy, submitSupportRunFeedback, type LicenseMessage, type LicenseMessagePreview, type LicenseMessagingData, type MessageAssistItem, type SupportRun } from "../lib/bff-client";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { clearMessageDraft, listMessageTemplates, readMessageDraft, removeMessageTemplate, renderMessageTemplate, saveMessageTemplate, writeMessageDraft, type MessageTemplate } from "../lib/message-templates";
import { operatorContextHref } from "../lib/operator-context";
import { createLicenseRouteRef } from "../lib/navigation";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";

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

function SupportRunPanel({ resource, onRefresh, onUseDraft }: {
  resource: Resource<SupportRun>;
  onRefresh: () => void;
  onUseDraft: (draft: string) => void;
}) {
  if (resource.loading && !resource.data) return <section className="message-assist-panel" aria-label="Conversation reply draft" aria-busy="true"><div className="message-assist-loading"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Preparing a reply from this conversation…</div></section>;
  if (resource.error && !resource.data) return <section className="message-assist-panel message-assist-panel-error" aria-label="Conversation reply draft"><div className="message-assist-heading"><AlertTriangle size={17} aria-hidden="true" /><div><h3>Reply assistance unavailable</h3><p>{resource.error}</p></div></div><Button size="sm" variant="outline" onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" />Try again</Button></section>;
  const run = resource.data;
  if (!run) return null;
  const ready = run.availability === "generated" && Boolean(run.customerDraft);
  return <section className={`message-assist-panel ${ready ? "is-ready" : "is-hold"}`} aria-label="Conversation reply draft">
    <div className="message-assist-heading"><span className="message-assist-icon" aria-hidden="true">{ready ? <Sparkles size={17} /> : <Info size={17} />}</span><div><div className="message-assist-title-row"><h3>{ready ? "Suggested reply" : run.availability === "no_reply" ? "No unanswered ULO message" : "Draft unavailable"}</h3><Badge variant={ready ? "success" : "warning"}>{run.deliveryPermission === "manual_send" ? "Review before sending" : "Copy only"}</Badge></div><p>{run.summary}</p></div></div>
    {ready && <blockquote className="message-assist-draft" data-message-assist-draft="true">{run.customerDraft}</blockquote>}
    {run.reviewReasons.length > 0 && <p className="message-assist-limitations">Review: {run.reviewReasons.map(reason => reason.replaceAll("_", " ")).join(", ")}.</p>}
    {run.reason && <p className="message-assist-limitations">Reason: {run.reason.replaceAll("_", " ")}</p>}
    <div className="message-assist-actions">{ready && run.customerDraft && <Button size="sm" onClick={() => onUseDraft(run.customerDraft!)}><FileText size={14} aria-hidden="true" />Use this draft</Button>}<Button size="sm" variant="outline" disabled={resource.refreshing} onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" />Regenerate</Button></div>
    <p className="message-assist-boundary">Review and edit the wording. NodeHub never sends automatically.</p>
  </section>;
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
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleMessages = useMemo(() => conversation.messages.filter(message => {
    const matchesText = !normalizedQuery || message.body.toLocaleLowerCase().includes(normalizedQuery);
    return matchesText && (!unreadOnly || messageIsUnread(message));
  }), [conversation.messages, normalizedQuery, unreadOnly]);
  const knownUnread = conversation.unreadCount;
  const visibleLabel = `${visibleMessages.length.toLocaleString()} of ${conversation.messages.length.toLocaleString()} returned`;
  const latestReturnedId = conversation.messages.at(-1)?.id ?? null;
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
    {conversation.messages.length === 0 ? <div className="message-thread-empty">No messages have been returned for this conversation.</div> : visibleMessages.length === 0 ? <div className="message-thread-empty">No messages match the current {unreadOnly ? "unread filter" : "search"}. <Button variant="ghost" size="sm" onClick={() => { onQueryChange(""); onUnreadOnlyChange(false); }}>Clear filters</Button></div> : <div className="message-thread-list" aria-label="Messages with ULO">
      {visibleMessages.map(message => <article ref={message.id === conversation.messages.at(-1)?.id ? latestMessage : undefined} key={message.id} className={`message-bubble ${message.isMine ? "is-mine" : "is-theirs"} ${messageIsUnread(message) ? "is-unread" : ""}`}>
        <div className="message-bubble-meta"><span>{message.isMine ? "You" : "ULO"}{messageIsUnread(message) && <span className="message-unread-label">Unread</span>}{message.readState === "unknown" && <span className="message-unknown-label">Read state unavailable</span>}</span><time dateTime={message.sentAt}>{formatTimestampUtc(message.sentAt)} UTC</time></div>
        <p>{message.body}</p>
        {message.readState === "read" && message.readAt && <p className="message-read-at">Read {formatTimestampUtc(message.readAt)} UTC</p>}
      </article>)}
    </div>}
    {conversation.hasMore === true && <p className="message-thread-boundary">Showing the latest {conversation.messages.length.toLocaleString()} messages. Earlier history is available in the Unetwork portal.</p>}
  </section>;
}

function MessageReview({ preview, draft, busy, confirmed, onConfirmed, onConfirm, onBack }: { preview: LicenseMessagePreview; draft: string; busy: boolean; confirmed: boolean; onConfirmed: (value: boolean) => void; onConfirm: () => void; onBack: () => void }) {
  return <section className="message-review" aria-label="Review message before sending">
    <div className="message-review-heading"><ShieldCheck size={18} aria-hidden="true" /><div><h3>Review exact message</h3><p>This is a server-bound review for {preview.alias || "the selected license"}. No wallet signature or transaction is involved.</p></div></div>
    <blockquote>{draft.trim()}</blockquote>
    <p className="message-review-meta">{preview.messageLength.toLocaleString()} characters · review expires {formatTimestampUtc(preview.expiresAt)} UTC</p>
    {preview.liveAccepted ? <>
      <label className="message-confirm-label"><input aria-label="Confirm exact message" type="checkbox" checked={confirmed} onChange={event => onConfirmed(event.target.checked)} /><span>I confirm this exact message will be sent to the ULO for this license. NodeHub will make one upstream request and verify the result.</span></label>
      <div className="message-review-actions"><Button disabled={busy || !confirmed} onClick={onConfirm}>{busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}{busy ? "Sending and verifying…" : "Confirm and send"}</Button><Button variant="ghost" disabled={busy} onClick={onBack}>Back to editing</Button></div>
    </> : <>
      <p role="note" className="message-gated-note"><strong>Sending is not enabled in this deployment.</strong> Nothing was sent because the provider write and readback contract is not verified.</p>
      <div className="message-review-actions"><Button variant="ghost" disabled={busy} onClick={onBack}>Back to editing</Button></div>
    </>}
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

export function LicenseMessaging({ licenseId, conversationId, page, licenseAlias, identity, revision, onUnauthorized, autoAssist = false, preparedRunId }: HistoryContext & { licenseId: string; conversationId?: string; page: number; licenseAlias?: string | null; autoAssist?: boolean; preparedRunId?: string }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseMessagingData> | null>(null);
  const [draft, setDraft] = useState("");
  const [draftHydratedKey, setDraftHydratedKey] = useState("");
  const [draftStatus, setDraftStatus] = useState<"idle" | "saved">("idle");
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [preview, setPreview] = useState<LicenseMessagePreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [notice, setNotice] = useState("");
  const [messageQuery, setMessageQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [assistRequested, setAssistRequested] = useState(false);
  const [assistRetry, setAssistRetry] = useState(0);
  const [assistResult, setAssistResult] = useState<Resource<SupportRun> | null>(null);
  const [assistKey, setAssistKey] = useState(() => crypto.randomUUID());
  const [assistParentRunId, setAssistParentRunId] = useState<string | undefined>();
  const [assistApplied, setAssistApplied] = useState(false);
  const requestedDraft = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  // The read identity stays stable across a manual refresh so `startResourceRead`
  // can hand back the last good snapshot while it revalidates and keep it on
  // screen if the refresh fails. `retry` only re-triggers the effect.
  const readIdentity = [identity, licenseId, conversationId, page, revision].join(":");
  const currentData = result?.identity === readIdentity ? result.data : null;
  const latestMessageId = currentData?.conversation?.messages.at(-1)?.id ?? null;
  const draftScope = currentData?.draftScope ?? null;
  const draftKey = `${identity}:${draftScope ?? "pending"}`;
  const assistIdentity = `${readIdentity}:${currentData?.conversationRef ?? ""}:${latestMessageId ?? ""}`;
  const resultRef = useRef<Resource<LicenseMessagingData> | null>(null);
  resultRef.current = result;
  const assistRef = useRef<Resource<SupportRun> | null>(null);
  assistRef.current = assistResult;
  const displayedAssist = assistResult?.identity === assistIdentity && assistResult.data?.licenseId === licenseId
    && assistResult.data?.conversationRef === currentData?.conversationRef
    && assistResult.data?.latestMessageId === latestMessageId ? assistResult : null;

  useEffect(() => {
    if (requestedDraft.current === null || !assistResult || assistResult.loading || assistResult.refreshing || assistResult.identity !== assistIdentity) return;
    const original = requestedDraft.current;
    requestedDraft.current = null;
    const suggestion = assistResult.data;
    if (suggestion?.availability === "generated" && suggestion.customerDraft && draft === original && !draft.trim()) {
      setDraft(suggestion.customerDraft);
      setAssistApplied(true);
      setDraftStatus("idle");
      setNotice("Suggested reply added. Edit it before review.");
    } else {
      setNotice(assistResult.error || "Open Decision details to review the suggestion. Your reply has been kept.");
    }
  }, [assistResult, draft, assistIdentity]);

  useEffect(() => startResourceRead(readIdentity, signal => getLicenseMessaging(licenseId, page, undefined, signal, conversationId), setResult, onUnauthorized, { previous: resultRef.current }), [readIdentity, retry, licenseId, conversationId, page, onUnauthorized]);
  useEffect(() => {
    if (!currentData?.conversationRef || !latestMessageId || (!assistRequested && !preparedRunId)) return;
    return startResourceRead(assistIdentity, async signal => ({ version: 1 as const, route: "/api/licenses/messaging/support-brain/runs", state: "ok" as const, sources: [], data: await (assistRequested
      ? createSupportRun({ licenseId, conversationId: currentData.conversationRef!, idempotencyKey: assistKey, expectedLatestMessageId: latestMessageId, parentRunId: assistParentRunId }, signal)
      : getSupportRun(preparedRunId!, undefined, signal)) }), setAssistResult, onUnauthorized, { previous: assistRef.current });
  }, [assistIdentity, assistRetry, assistRequested, assistKey, assistParentRunId, preparedRunId, currentData?.conversationRef, latestMessageId, licenseId, onUnauthorized]);
  useEffect(() => {
    setDraftHydratedKey("");
    setDraft(draftScope ? readMessageDraft(identity, draftScope) : "");
    setDraftHydratedKey(draftKey);
    setTemplates(listMessageTemplates(identity));
    setPreview(null); setConfirmed(false); setUncertain(false); setNotice(""); setMessageQuery(""); setUnreadOnly(false); setDraftStatus("idle"); setAssistRequested(false); setAssistRetry(0); setAssistResult(null); setAssistApplied(false);
    return () => pending.current?.abort();
  }, [identity, draftKey, draftScope]);
  useEffect(() => { if (autoAssist) setAssistRequested(true); }, [autoAssist]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (draftHydratedKey !== draftKey || !draftScope || preview || uncertain) return;
    const timer = window.setTimeout(() => { if (writeMessageDraft(identity, draftScope, draft)) setDraftStatus(draft ? "saved" : "idle"); }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, draftHydratedKey, draftKey, draftScope, identity, preview, uncertain]);
  // Track the newest hydrated draft per key so leaving a conversation cannot
  // drop text the 250ms debounce has not written yet. Only a hydrated value is
  // ever queued: the previous render's value would otherwise be written back
  // after a verified send clears the draft, resurrecting a sent message.
  const draftFlush = useRef<{ identity: string; scope: string; value: string } | null>(null);
  useEffect(() => {
    draftFlush.current = draftHydratedKey === draftKey && draftScope ? { identity, scope: draftScope, value: draft } : null;
  }, [draft, draftHydratedKey, draftKey, draftScope, identity]);
  useEffect(() => () => {
    const queued = draftFlush.current;
    draftFlush.current = null;
    if (queued) writeMessageDraft(queued.identity, queued.scope, queued.value);
  }, [draftKey]);

  const current = result?.identity === readIdentity ? result : null;
  if (!current || (current.loading && !current.data)) return <Card aria-busy="true"><CardContent className="flex items-center gap-2 p-5 text-sm text-[var(--text-muted)]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading license messaging…</CardContent></Card>;
  if (current.error && !current.data) return <Card className="state-callout"><CardHeader><CardTitle>Messages with ULO</CardTitle></CardHeader><CardContent><p role="alert" className="text-sm">{current.error}</p>{current.errorCode && <details className="message-diagnostics"><summary>Diagnostic details</summary><code>{current.errorCode}</code>{current.requestId && <p>Request: <code>{current.requestId}</code></p>}</details>}<Button className="mt-4" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Try again</Button></CardContent></Card>;
  const data = current.data;
  if (!data) return null;
  const conversation = data.conversation;
  const eligible = data.eligibility.isEligible && !uncertain;
  const archived = conversation?.isArchived === true;
  const displayAlias = licenseAlias?.trim() || data.alias || "this license";
  const refreshConversation = () => { if (busy) return; setRetry(value => value + 1); };
  const templateContext = { alias: displayAlias, licenseId, leaseEnd: formatDate(data.lease.endAt) };
  // A refresh keeps the last draft context on screen while it revalidates.
  const requestAssist = () => { if (busy || !data.conversationRef) return; requestedDraft.current = draft; setAssistParentRunId(displayedAssist?.data?.runId); setAssistKey(crypto.randomUUID()); setAssistRequested(true); setAssistRetry(value => value + 1); };
  const useAssistDraft = (value: string) => { setDraft(value); setAssistApplied(true); setDraftStatus("idle"); setNotice("Verified-context draft copied into the composer. Edit it before review."); };
  const copyDraft = async () => {
    if (!draft.trim()) return;
    try {
      await navigator.clipboard.writeText(draft.trim());
    } catch { setNotice("Copy could not be confirmed. Select the reply text and copy it manually."); return; }
    setNotice("Reply copied. You can paste it into the ULO conversation after reviewing the wording.");
    try {
      if (displayedAssist?.data) {
        const run = displayedAssist.data;
        await submitSupportRunFeedback(run.runId, run.customerDraft === draft.trim() ? "approved_unchanged" : "approved_edited", draft.trim());
        await recordSupportRunCopy(run.runId);
      }
    } catch { setNotice("Reply copied, but NodeHub could not save the review record. Check the conversation before using the text."); }
  };
  const sendPreview = async () => {
    if (busy || !draft.trim()) return;
    if (assistApplied && (!displayedAssist?.data || displayedAssist.data.deliveryPermission !== "manual_send")) { setNotice("This assisted reply is copy only or its conversation has changed. Review the text, then copy it for manual use."); return; }
    const controller = new AbortController(); pending.current = controller; setBusy(true); setNotice(""); setPreview(null); setConfirmed(false);
    try {
      if (assistApplied && displayedAssist?.data) {
        const run = displayedAssist.data;
        await submitSupportRunFeedback(run.runId, run.customerDraft === draft.trim() ? "approved_unchanged" : "approved_edited", draft.trim(), controller.signal);
      }
      const value = await previewLicenseMessage(licenseId, page, draft, controller.signal, undefined, assistApplied ? displayedAssist?.data?.runId : undefined);
      if (!controller.signal.aborted) setPreview(value);
    }
    catch (error) { if (!controller.signal.aborted) { setNotice(errorText(error)); if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized(); } }
    finally { if (pending.current === controller) pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  };
  const sendConfirmed = async () => {
    if (!preview || !confirmed || busy) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setNotice(""); setPreview(null); setConfirmed(false);
    try {
      const value = await confirmLicenseMessage(preview.confirmationId, licenseId, controller.signal);
      if (controller.signal.aborted) return;
      if (value.state === "verified") { setDraft(""); if (draftScope) clearMessageDraft(identity, draftScope); setUncertain(false); setNotice(`Message sent and verified with Unetwork at ${formatTimestampUtc(value.sentAt)} UTC.`); setRetry(count => count + 1); }
      else { setUncertain(true); setNotice("The upstream result could not be confirmed. Do not retry automatically; refresh the conversation and verify whether this exact message appears."); }
    } catch (error) { if (!controller.signal.aborted) { setUncertain(true); setNotice("The message result could not be confirmed. Do not retry automatically; refresh the conversation and verify whether this exact message appears."); if (error instanceof LicenseMessagingError && error.status === 401) onUnauthorized(); } }
    finally { if (pending.current === controller) pending.current = null; if (!controller.signal.aborted) setBusy(false); }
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
      {!preview && displayedAssist && <details className="message-optional-details" open><summary>Reply assistance</summary><SupportRunPanel resource={displayedAssist} onRefresh={requestAssist} onUseDraft={useAssistDraft} /></details>}
      {!eligible ? <div className="flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-inset)] p-4 text-sm"><LockKeyhole size={17} className="mt-0.5 shrink-0 text-[var(--text-subtle)]" aria-hidden="true" /><div><p className="font-medium text-[var(--text-strong)]">Messaging is unavailable for this license</p><p className="mt-1 leading-5 text-[var(--text-muted)]">{uncertain ? "The last provider result needs inspection before another send." : `${reasonLabel(data.eligibility.reason)}. NodeHub will not attempt a message request.`}</p></div></div> : preview ? <MessageReview preview={preview} draft={draft} busy={busy} confirmed={confirmed} onConfirmed={setConfirmed} onConfirm={() => void sendConfirmed()} onBack={() => { setPreview(null); setConfirmed(false); }} /> : <div className="message-composer"><div className="message-composer-heading"><div><label className="block text-sm font-medium text-[var(--text-strong)]" htmlFor={`license-message-${licenseId}`}>Reply to {displayAlias}</label><p className="panel-note mt-1">Your message goes only to this operator.</p></div><div className="message-composer-heading-actions">{assistApplied && <span className="message-draft-status">Draft loaded · edit before review</span>}<Button type="button" variant="outline" size="sm" disabled={busy || !data.conversationRef || assistResult?.loading || assistResult?.refreshing} onClick={requestAssist}><Sparkles size={14} aria-hidden="true" />{assistResult?.loading || assistResult?.refreshing ? "Preparing reply…" : "Suggest reply"}</Button>{draftStatus === "saved" && <span className="message-draft-status">Draft saved locally</span>}</div></div><details className="message-optional-details message-template-disclosure"><summary>Templates</summary><TemplateTools identity={identity} draft={draft} templates={templates} onTemplatesChange={setTemplates} onInsert={template => { setDraft(renderMessageTemplate(template.body, templateContext)); setDraftStatus("idle"); setNotice(""); }} onNotice={setNotice} /></details><textarea id={`license-message-${licenseId}`} name={`license-message-${licenseId}`} autoComplete="off" aria-describedby={`license-message-help-${licenseId}`} className="ui-field message-composer-input" maxLength={5000} disabled={busy || uncertain} placeholder="Write your reply…" onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void sendPreview(); } }} value={draft} onChange={event => { setDraft(event.target.value); if (!event.target.value.trim()) setAssistApplied(false); setDraftStatus("idle"); setNotice(""); }} /><div className="message-composer-footer"><p id={`license-message-help-${licenseId}`} className="panel-note">{draft.length.toLocaleString()}/5,000 · Ctrl/⌘ + Enter to review</p><Button size="sm" disabled={busy || !draft.trim() || uncertain || (assistApplied && displayedAssist?.data?.deliveryPermission !== "manual_send")} onClick={() => void sendPreview()}>{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}{busy ? "Preparing review…" : "Review reply"}</Button><Button size="sm" variant="outline" disabled={!draft.trim() || busy} onClick={() => void copyDraft()}><Copy size={14} aria-hidden="true" />Copy reply</Button></div></div>}
      {!eligible && draft.trim() && <div className="message-composer"><label className="block text-sm font-medium text-[var(--text-strong)]" htmlFor={`copy-reply-${licenseId}`}>Reply for manual use</label><textarea id={`copy-reply-${licenseId}`} className="ui-field message-composer-input" readOnly value={draft} /><div className="message-composer-footer"><p className="panel-note">Sending is gated. Review and copy the exact wording.</p><Button size="sm" variant="outline" onClick={() => void copyDraft()}><Copy size={14} aria-hidden="true" />Copy reply</Button></div></div>}
      {uncertain && <Button variant="outline" size="sm" disabled={busy} onClick={() => { setUncertain(false); setNotice(""); setRetry(value => value + 1); }}><CheckCircle2 size={14} aria-hidden="true" />Refresh and check current conversation</Button>}
      {notice && <p role="status" className="rounded-lg border border-[var(--border)] p-3 text-sm leading-5 text-[var(--text-muted)]">{notice}</p>}

    </div>
  </section>;
}
