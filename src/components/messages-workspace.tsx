import { LicenseMessagingError } from "../lib/bff-client";
import { requestCommunitySummary } from "../lib/broadcast-community";
import { useMessageInbox, type InboxItem } from '../lib/message-inbox';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, LoaderCircle, Megaphone, MessageSquare, RefreshCw, Search, X } from "lucide-react";
import { getMessageScanStatus, continueMessageScan, startMessageScan, retryMessageScan, type AccountStatus, type LicensesOverview, type MessageAssistItem, type MessageScanResult } from "../lib/bff-client";
import { formatTimestampUtc } from "../lib/reward-format";
import type { HistoryContext } from "./license-history";
import { LicenseMessaging } from "./license-messaging";
import { requestDraftBatch } from "../lib/message-draft-batch";
import { MessageDraftBatch } from "./message-draft-batch";
import { MessageBroadcastPanel } from "./messages-broadcast";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type License = NonNullable<LicensesOverview["licenses"]>[number] & { preparedAssist?: MessageAssistItem; conversationId?: string };
type ScanAssistItem = Omit<MessageAssistItem, "licenseId"> & { licenseId: string | null; scanKey: string; discoveryOnly?: boolean; isArchived?: boolean; conversationId?: string };
type InboxFilter = "needs_reply" | "waiting" | "all";
type MessagesMode = "inbox" | "broadcast" | "batch";
type ScanState = { status: "idle" | "loading" | "complete" | "error"; data: MessageScanResult | null; error: string | null };

const FILTERS: Array<{ id: InboxFilter; label: string }> = [
  { id: "needs_reply", label: "Needs reply" },
  { id: "waiting", label: "Waiting" },
  { id: "all", label: "All conversations" },
];

const compactId = (value: string | null | undefined) => value ? value.length > 22 ? `${value.slice(0, 9)}…${value.slice(-8)}` : value : "License identity unavailable";
const activity = (value: string | null | undefined) => {
  const formatted = formatTimestampUtc(value);
  return formatted === "—" ? "Activity not reported" : `${formatted} UTC`;
};
const statusFor = (item: ScanAssistItem): "needs_you" | "drafts_ready" | "waiting" => {
  if (item.isArchived || item.context.latestFrom === "you") return "waiting";
  if (item.decision?.route === "no_action") return "waiting";
  if (item.decision?.route === "ready") return "drafts_ready";
  if (item.state === "ready") return "drafts_ready";
  if (item.state === "no_action") return "waiting";
  return "needs_you";
};

function scanItemToAssist(item: MessageScanResult["items"][number]): ScanAssistItem {
  const state = item.state === "drafts_ready" ? "ready" : item.state === "waiting" ? "no_action" : "hold";
  const intent = item.decision?.intent;
  const allowed = new Set<MessageAssistItem["intent"]>(["uptime_status", "maintenance", "rewards", "lease", "general", "sensitive_request", "escalation"]);
  return {
    source: "upstream",
    engine: "nodehub-policy-v1",
    state,
    // A conversation id or dedupe key is not a provider license identity. Keep
    // unresolved scan rows visible for review, but never turn them into a
    // message target by fabricating a license id.
    licenseId: item.licenseId,
    alias: item.alias,
    intent: allowed.has(intent as MessageAssistItem["intent"]) ? intent as MessageAssistItem["intent"] : "general",
    risk: item.state === "drafts_ready" ? "assist" : "review",
    confidence: item.state === "drafts_ready" ? "high" : "none",
    summary: item.summary,
    draft: item.draft,
    reasonCode: item.reasonCode ?? item.failureCode ?? undefined,
    evidence: [],
    limitations: item.failureCode ? ["Preparation failed; review the live conversation before retrying."] : [],
    latestMessageAt: item.latestActivityAt,
    context: { returnedMessageCount: item.unreadCount, consideredMessageCount: item.unreadCount, latestFrom: item.state === "waiting" ? "you" : "ulo" },
    fetchedAt: item.updatedAt,
    decision: item.decision,
    scanKey: item.dedupeKey,
    conversationId: item.conversationId ?? undefined,
  };
}
function inboxItemToAssist(item: InboxItem): ScanAssistItem {
  return { source: "upstream", engine: "nodehub-policy-v1", state: item.isArchived || item.latestFrom === "you" ? "no_action" : "hold",
    licenseId: item.licenseId, alias: item.alias, intent: "general", risk: "review", confidence: "none",
    summary: item.preview || "Open conversation to read messages.", draft: null, evidence: [], limitations: [],
    latestMessageAt: item.latestActivityAt, fetchedAt: item.latestActivityAt,
    context: { returnedMessageCount: 0, consideredMessageCount: 0, latestFrom: item.latestFrom === "unknown" ? "none" : item.latestFrom },
    scanKey: item.conversationId, conversationId: item.conversationId, isArchived: item.isArchived, discoveryOnly: true };
}
const statusLabel = (item: ScanAssistItem) => item.isArchived ? "Archived" : item.decision?.route === "blocked" ? "Blocked" : item.decision?.route === "escalation" ? "Escalation" : item.decision?.route === "no_action" ? "No reply needed" : item.decision?.route === "ready" ? "Draft ready" : item.state === "ready" ? "Draft ready" : item.state === "no_action" ? "Waiting" : item.state === "escalation" ? "Escalation" : "Needs review";
const statusVariant = (item: ScanAssistItem) => item.decision?.route === "ready" || item.state === "ready" ? "success" : item.decision?.route === "no_action" || item.state === "no_action" ? "muted" : "warning";

type SearchState = { query: string; page: number; retry: number; onQuery: (value: string) => void; onPage: (value: number) => void; onRetry: () => void };

function SearchPanel({ search, selectedId, onSelect, historyContext, focusOnMount = false, busy = false }: { search: SearchState; selectedId: string | null; onSelect: (license: License) => void; historyContext?: HistoryContext; focusOnMount?: boolean; busy?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const active = search.query.trim().length > 0;
  useLayoutEffect(() => { if (focusOnMount) inputRef.current?.focus(); }, [focusOnMount]);
  const result = useLicenseDirectorySearch({
    query: search.query,
    page: search.page,
    pageSize: 20,
    leasedOnly: true,
    identity: historyContext?.identity,
    revision: (historyContext?.revision ?? 0) + search.retry,
    enabled: Boolean(historyContext?.identity && active),
    onUnauthorized: historyContext?.onUnauthorized,
  });
  const pending = active && Boolean(!result || result.loading || result.data?.coverage.state === "building");
  const matches = active ? result?.data?.licenses ?? [] : [];
  const incomplete = Boolean(active && !result?.error && (result?.partial || (result?.missing?.length ?? 0) > 0));
  const clear = () => { search.onQuery(""); search.onPage(1); inputRef.current?.focus(); };
  return <div className="message-inbox-search">
    <label className="message-search-field"><span className="sr-only">Search all conversations</span><Input ref={inputRef} type="search" name="message-search" autoComplete="off" maxLength={120} placeholder="Search all licenses by alias or ID" aria-label="Search all conversations" aria-controls={active ? "message-target-results" : undefined} value={search.query} onChange={event => { search.onQuery(event.target.value); search.onPage(1); }} onKeyDown={event => { if (event.key === "Escape" && search.query) { event.preventDefault(); clear(); } }} /><Search size={15} aria-hidden="true" /></label>
    {search.query && <Button size="icon" variant="ghost" aria-label="Clear conversation search" onClick={clear}><X size={15} aria-hidden="true" /></Button>}
    {active && <div id="message-target-results" className="message-search-results" role="region" aria-label="Conversation search results" aria-busy={pending}>
      <p role="status">{result?.error ? "Search unavailable" : pending ? "Searching the account…" : `${result?.data?.pagination.totalCount?.toLocaleString() ?? 0} matching operators`}</p>
      {result?.error && <div className="message-inline-error" role="alert"><span>{result.error}</span><Button size="sm" variant="outline" onClick={search.onRetry}>Retry search</Button></div>}
      {!pending && !result?.error && matches.length === 0 && <p>{incomplete ? "Search coverage is incomplete. Retry before treating this as empty." : "No matching operators."}</p>}
      {matches.map(license => <button key={license.id} type="button" className={`message-search-result ${selectedId === license.id ? "is-selected" : ""}`} disabled={busy} aria-current={selectedId === license.id ? "true" : undefined} onClick={() => onSelect(license)}><span><strong>{license.alias || "Unnamed operator"}</strong><small>{compactId(license.id)}</small></span><ChevronRight size={15} aria-hidden="true" /></button>)}
      {active && <LicenseDirectoryPagination label="Conversation search" info={result?.data?.pagination} loading={pending} onChange={search.onPage} />}
    </div>}
  </div>;
}

function ConversationRow({ item, target, selected, busy, onSelect }: { item: ScanAssistItem; target?: License; selected: boolean; busy: boolean; onSelect: (item: ScanAssistItem, target?: License) => void }) {
  const title = item.alias || target?.alias || "Unnamed operator";
  const targetVerified = Boolean(item.licenseId && target?.id === item.licenseId);
  return <button type="button" className={`message-conversation-row ${selected ? "is-selected" : ""}`} aria-current={selected ? "true" : undefined} disabled={!targetVerified || busy} title={targetVerified ? undefined : "A verified license target is required before opening this conversation."} onClick={() => { if (targetVerified) onSelect(item, target); }}>
    <span className="message-conversation-row-main"><span className="message-conversation-row-title"><strong>{title}</strong><Badge variant={statusVariant(item)}>{statusLabel(item)}</Badge></span><span className="message-conversation-row-summary">{item.summary}</span><span className="message-conversation-row-meta"><span>{activity(item.latestMessageAt)}</span></span></span>
    <ChevronRight size={16} aria-hidden="true" />
  </button>;
}

function ScanNotice({ scan, onRetry, onRetryFailed }: { scan: ScanState; onRetry: () => void; onRetryFailed?: () => void }) {
  if (scan.status === "idle") return null;
  if (scan.status === "loading") return <p className="message-coverage-note" role="status"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Scanning unread conversations…</p>;
  if (scan.status === "error") return <div className="message-inline-error" role="alert"><span>{scan.error ?? "The message scan could not be completed."}</span><Button size="sm" variant="outline" onClick={onRetry}><RefreshCw size={14} aria-hidden="true" />{scan.data?.run.state === "running" ? "Retry status" : "Retry scan"}</Button></div>;
  const run = scan.data?.run;
  if (!run) return null;
  const coverage = run.coverage.state === "complete" ? "all unread pages checked" : run.nextCursor ? "more pages remain" : "provider coverage incomplete";
  const progress = run.candidateCount === 0
    ? run.coverage.state === "complete" ? "No active unread conversations found" : "No active conversations found yet"
    : `${run.processedCount.toLocaleString()} conversations checked`;
  const label = run.nextCursor ? "Continue scan" : "Retry scan";
  return <div className="message-coverage-note" role="status"><span>{progress} · {coverage}.</span>{run.coverage.state !== "complete" && <Button size="sm" variant="outline" onClick={onRetry}>{label}</Button>}{run.failureCount > 0 && onRetryFailed && <Button size="sm" variant="outline" onClick={onRetryFailed}><RefreshCw size={14} aria-hidden="true" />Retry failed ({run.failureCount})</Button>}</div>;
}

export function MessagesWorkspace({ data, missing, scopeKey, accountError, onRetryAccount, licenses, licensesMissing = [], licensesLoading: _licensesLoading = false, targetPagination, historyContext, communityAvailable = false }: { communityAvailable?: boolean; data?: AccountStatus | null; missing: string[]; scopeKey?: string; accountError?: string | null; onRetryAccount?: () => void; licenses?: LicensesOverview | null; licensesMissing?: string[]; licensesLoading?: boolean; targetPagination?: ReactNode; historyContext?: HistoryContext }) {
  const batchEntryRequest = useRef(crypto.randomUUID());
  const [batchAvailable, setBatchAvailable] = useState(false);
  useEffect(() => {
    setBatchAvailable(false);
    if (!historyContext?.identity) return;
    const controller = new AbortController();
    void requestDraftBatch(null, undefined, controller.signal).then(result => { if (!controller.signal.aborted) setBatchAvailable(result.available === true); }).catch(() => {});
    return () => controller.abort();
  }, [historyContext?.identity, historyContext?.revision]);
  const [mode, setMode] = useState<MessagesMode>("inbox");
  const [communityReviews, setCommunityReviews] = useState<number | null>(null);
  useEffect(() => {
    if (!communityAvailable || !historyContext?.identity) { setCommunityReviews(null);return; }
    const controller = new AbortController();
    void requestCommunitySummary(controller.signal).then(value => { if (!controller.signal.aborted) setCommunityReviews(value.unreadReviews); })
      .catch(error => { if (!controller.signal.aborted && error instanceof LicenseMessagingError && error.status === 401) historyContext.onUnauthorized(); });
    return () => controller.abort();
  },[communityAvailable,historyContext?.identity,historyContext?.revision,historyContext?.onUnauthorized]);
  const [filter, setFilter] = useState<InboxFilter>("needs_reply");
  const [selected, setSelected] = useState<License | null>(null);
  const [conversationBusy, setConversationBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [focusSearch, setFocusSearch] = useState(false);
  const [scan, setScan] = useState<ScanState>({ status: "idle", data: null, error: null });
  const [scanAttempt, setScanAttempt] = useState(0);
  const [scanItems, setScanItems] = useState<ScanAssistItem[]>([]);
  const [scanItemsIdentity, setScanItemsIdentity] = useState<string | undefined>(historyContext?.identity);
  const [lastScanRunId, setLastScanRunId] = useState<string | null>(null);
  const scanController = useRef<AbortController | null>(null);
  const savedRunId = useRef<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const returnToInbox = useRef(false);
  const broadcastRef = useRef<HTMLElement>(null);
  const broadcastTriggerRef = useRef<HTMLButtonElement>(null);
  const previousMode = useRef(mode);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const selectedIdentity = useRef(historyContext?.identity);
  const inbox = useMessageInbox(historyContext?.identity ? `${scopeKey ?? "session"}:${historyContext.identity}` : undefined, historyContext?.revision);
  // Effects that clear state on an identity change run after render. Never let
  // prepared scan results from the previous account enter the new account's list.
  const currentScanItems = historyContext?.identity && scanItemsIdentity === historyContext.identity ? scanItems : [];
  useEffect(() => { if (inbox.unauthorized) historyContext?.onUnauthorized(); }, [inbox.unauthorized, historyContext]);
  const targets = useMemo(() => {
    const map = new Map((licenses?.licenses ?? []).map(license => [license.id, license]));
    for (const item of inbox.items) if (!map.has(item.licenseId)) map.set(item.licenseId, { id: item.licenseId, alias: item.alias });
    return map;
  }, [licenses?.licenses, inbox.items]);
  const items = useMemo(() => {
    const preparedByConversation = new Map(currentScanItems.filter(item => item.conversationId).map(item => [item.conversationId!, item]));
    const inboxIds = new Set(inbox.items.map(item => item.conversationId));
    const history = inbox.items.map(item => {
      const prepared = preparedByConversation.get(item.conversationId);
      // Fresh inbox activity invalidates older scan decisions, including a
      // prepared draft for a conversation that has since been answered.
      const stillCurrent = prepared && !item.isArchived && item.latestFrom !== "you"
        && prepared.latestMessageAt === item.latestActivityAt;
      return stillCurrent ? { ...prepared, alias: item.alias, conversationId: item.conversationId, scanKey: item.conversationId } : inboxItemToAssist(item);
    });
    // A scan can discover an older conversation outside the seven-day inbox
    // window. Keep that prepared item visible rather than dropping its draft or
    // attaching it to another conversation with the same license/activity pair.
    const scanOnly = currentScanItems.filter(item => item.conversationId && !inboxIds.has(item.conversationId));
    return [...history, ...scanOnly];
  }, [inbox.items, currentScanItems]);
  const counts = useMemo(() => ({
    needs_reply: items.filter(item => statusFor(item) !== "waiting").length,
    waiting: items.filter(item => statusFor(item) === "waiting").length,
    all: items.length,
  }), [items]);
  const visibleItems = useMemo(() => filter === "all" ? items : items.filter(item => filter === "needs_reply" ? statusFor(item) !== "waiting" : statusFor(item) === "waiting"), [filter, items]);
  const selectedItem = selected ? items.find(item => item.licenseId === selected.id && item.conversationId === selected.conversationId) : undefined;
  const clearSavedRun = useCallback(() => {
    savedRunId.current = null;
    setLastScanRunId(null);
    if (historyContext?.identity) {
      try { window.sessionStorage.removeItem(`nodehub:message-scan:${historyContext.identity}`); } catch { /* storage can be disabled */ }
    }
  }, [historyContext?.identity]);
  const applyScanResult = useCallback((result: MessageScanResult, identity: string | undefined) => {
    const failed = result.run.state === "failed";
    setScan({ status: result.run.state === "running" ? "loading" : failed ? "error" : "complete", data: result, error: failed ? `Message scan failed${result.run.errorCode ? ` (${result.run.errorCode})` : ""}.` : null });
    setLastScanRunId(result.run.runId);
    setScanItems(result.items.map(scanItemToAssist));
    setScanItemsIdentity(identity);
  }, []);
  const pollScanStatus = useCallback(async (runId: string, controller: AbortController, identity: string | undefined, restoring = false) => {
    let polls = 0;
    let pages = 0;
    while (!controller.signal.aborted) {
      try {
        const result = await getMessageScanStatus(runId, undefined, controller.signal);
        if (controller.signal.aborted) return;
        // A failed discovery from the old manual-only inbox has no reusable
        // results. Do not revive its warning beside successfully loaded history.
        // Active runs and useful saved drafts still resume normally.
        if (restoring && !result.run.nextCursor && result.run.state !== "running" && result.run.coverage.state !== "complete" && result.items.length === 0) {
          setScan({ status: "idle", data: null, error: null });
          clearSavedRun();
          return;
        }
        applyScanResult(result, identity);
        if (result.run.state !== "running") {
          // Each request handles only one provider page. Pause/reload never
          // starts another page; resuming reauthorizes the current session.
          if (!restoring && result.run.nextCursor && result.run.state === "partial" && pages++ < 25) {
            const continued = await continueMessageScan(runId, undefined, controller.signal);
            if (controller.signal.aborted) return;
            applyScanResult(continued, identity);
            polls = 0;
            continue;
          }
          return;
        }
        polls += 1;
        if (polls >= 60) {
          setScan({ status: "error", data: result, error: "The saved message scan is still running; retry status before treating the inbox as empty." });
          return;
        }
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 1000);
          controller.signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : null;
          if (status === 401) historyContext?.onUnauthorized();
          if (status === 404) clearSavedRun();
          setScan({ status: "error", data: null, error: "The saved message scan status is unavailable; retry status." });
        }
        return;
      }
    }
  }, [applyScanResult, clearSavedRun, historyContext?.onUnauthorized]);

  useEffect(() => () => scanController.current?.abort(), []);
  useEffect(() => {
    if (selectedIdentity.current === historyContext?.identity) return;
    selectedIdentity.current = historyContext?.identity;
    scanController.current?.abort();
    savedRunId.current = null;
    setSelected(null); setScanItems([]); setScanItemsIdentity(historyContext?.identity); setScan({ status: "idle", data: null, error: null }); setLastScanRunId(null); setMode("inbox"); setFilter("needs_reply"); setQuery(""); setPage(1); setRetry(0);
  }, [historyContext?.identity]);
  useEffect(() => { if (focusSearch) setFocusSearch(false); }, [focusSearch]);
  useEffect(() => {
    if (!historyContext?.identity) return;
    let runId = null;
    try { runId = window.sessionStorage.getItem(`nodehub:message-scan:${historyContext.identity}`); } catch { /* storage can be disabled */ }
    if (!runId) return;
    savedRunId.current = runId;
    setLastScanRunId(runId);
    const controller = new AbortController();
    scanController.current = controller;
    void pollScanStatus(runId, controller, historyContext.identity, true);
    return () => { controller.abort(); if (scanController.current === controller) scanController.current = null; };
  }, [historyContext?.identity, pollScanStatus]);
  useLayoutEffect(() => {
    if (mode === "broadcast") broadcastRef.current?.focus();
    else if (previousMode.current === "broadcast") broadcastTriggerRef.current?.focus();
    else if (selected) headingRef.current?.focus();
    else if (returnToInbox.current) {
      returnToInbox.current = false;
      const opener = openerRef.current;
      if (opener?.isConnected && opener.getClientRects().length && !opener.matches(":disabled")) opener.focus();
      else setFocusSearch(true);
    }
    previousMode.current = mode;
  }, [selected, mode]);

  const scanMessages = useCallback(async () => {
    if (!historyContext || scan.status === "loading") return;
    scanController.current?.abort();
    const resumable = scan.data?.run.nextCursor ? scan.data.run.runId : null;
    if (!resumable) clearSavedRun();
    const controller = new AbortController(); scanController.current = controller;
    setScan({ status: "loading", data: scan.data, error: null }); setScanAttempt(value => value + 1);
    try {
      const result = resumable ? await continueMessageScan(resumable, undefined, controller.signal) : await startMessageScan(undefined, controller.signal);
      if (controller.signal.aborted) return;
      applyScanResult(result, historyContext.identity);
      savedRunId.current = result.run.runId;
      try { if (historyContext?.identity) window.sessionStorage.setItem(`nodehub:message-scan:${historyContext.identity}`, result.run.runId); } catch { /* storage can be disabled */ }
      if (result.run.state === "running") void pollScanStatus(result.run.runId, controller, historyContext.identity);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (typeof error === "object" && error !== null && "status" in error && error.status === 401) historyContext.onUnauthorized();
      setScan({ status: "error", data: scan.data, error: error instanceof Error ? error.message : "The message scan could not be completed." });
    }
  }, [applyScanResult, clearSavedRun, historyContext, pollScanStatus, scan.status, scan.data]);

  const retryFailed = useCallback(async () => {
    if (!historyContext || !lastScanRunId || scan.status === "loading") return;
    const controller = new AbortController(); scanController.current = controller;
    setScan({ status: "loading", data: scan.data, error: null });
    try {
      const result = await retryMessageScan(lastScanRunId, undefined, controller.signal);
      if (controller.signal.aborted) return;
      applyScanResult(result, historyContext.identity);
      savedRunId.current = result.run.runId;
      try { if (historyContext?.identity) window.sessionStorage.setItem(`nodehub:message-scan:${historyContext.identity}`, result.run.runId); } catch { /* storage can be disabled */ }
      if (result.run.state === "running") void pollScanStatus(result.run.runId, controller, historyContext.identity);
    } catch (error) {
      if (controller.signal.aborted) return;
      setScan({ status: "error", data: scan.data, error: error instanceof Error ? error.message : "The failed items could not be retried." });
    }
  }, [applyScanResult, historyContext, lastScanRunId, pollScanStatus, scan.status, scan.data]);

  const openConversation = (itemOrTarget?: ScanAssistItem | License, explicitTarget?: License) => {
    if (conversationBusy) return;
    const isAssist = Boolean(itemOrTarget && "state" in itemOrTarget);
    const item = isAssist ? itemOrTarget as ScanAssistItem : undefined;
    const next = explicitTarget ?? (isAssist && item?.licenseId ? targets.get(item.licenseId) : itemOrTarget as License | undefined);
    if (!next) return;
    const preparedAssist = !item?.discoveryOnly && item?.licenseId === next.id ? item as MessageAssistItem : undefined;
    // Preserve the original list/search target when advancing with Next reply.
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement.matches(".message-conversation-row, .message-search-result")) openerRef.current = activeElement;
    setSelected({ ...next, alias: item ? item.alias : next.alias, conversationId: item?.conversationId, ...(preparedAssist ? { preparedAssist } : {}) });
    setMode("inbox");
  };
  const closeConversation = () => { if (conversationBusy) return; returnToInbox.current = true; setSelected(null); };
  const selectedPreparedAssist = selectedItem ? !selectedItem.discoveryOnly && selectedItem.licenseId === selected?.id ? selectedItem as MessageAssistItem : undefined : selected?.preparedAssist;
  const selectedTarget = selected && selectedIdentity.current === historyContext?.identity ? { ...selected, preparedAssist: selectedPreparedAssist } : null;

  const replyQueue = items.filter(item => statusFor(item) !== "waiting" && item.licenseId && targets.has(item.licenseId));
  const queueIndex = replyQueue.findIndex(item => item.conversationId === selected?.conversationId && item.licenseId === selected?.id);
  const nextReply = replyQueue.slice(queueIndex + 1).find(item => item.conversationId !== selected?.conversationId || item.licenseId !== selected?.id)
    ?? replyQueue.slice(0, Math.max(queueIndex, 0)).find(item => item.conversationId !== selected?.conversationId || item.licenseId !== selected?.id);

  return <div className="messages-workspace" role="region" aria-label="Support inbox" data-message-mode={mode} data-message-selected={selected ? "true" : "false"}>
    <header className="message-inbox-header"><h2>Messages</h2></header>
    <p className="message-coverage-note" role="status">{inbox.loading ? `Loading ${inbox.loadingOlder ? "older history" : "the last 7 days"}… ${inbox.items.length} conversations available.` : inbox.complete ? `Last 7 days loaded · ${inbox.items.length} ${inbox.items.length === 1 ? "conversation" : "conversations"}${inbox.olderLoaded ? " including older history" : ""}` : "Recent conversations load automatically when connected."}</p>
    {inbox.error && <div className="message-inline-error" role="alert"><span>{inbox.error}</span><Button size="sm" variant="outline" onClick={() => void (inbox.complete ? inbox.loadOlder() : inbox.refresh())}>Retry history</Button></div>}
    {accountError && <div className="message-inline-error" role="status"><span>Account summary is unavailable; the conversation workspace can still be used.</span>{onRetryAccount && <Button size="sm" variant="outline" onClick={onRetryAccount}><RefreshCw size={14} aria-hidden="true" />Retry summary</Button>}</div>}
    <div className="message-inbox-toolbar">
      {mode === "inbox" && <><SearchPanel search={{ query, page, retry, onQuery: setQuery, onPage: setPage, onRetry: () => setRetry(value => value + 1) }} selectedId={selected?.id ?? null} onSelect={openConversation} historyContext={historyContext} focusOnMount={focusSearch} busy={conversationBusy} /><ScanNotice scan={scan} onRetry={() => { if (savedRunId.current && (!scan.data || scan.data.run.state === "running")) { scanController.current?.abort(); const controller = new AbortController(); scanController.current = controller; void pollScanStatus(savedRunId.current, controller, historyContext?.identity); } else void scanMessages(); }} onRetryFailed={() => { void retryFailed(); }} /></>}
      <div className="license-action-toolbar message-action-toolbar" role="group" aria-label="Messages actions">
        <button type="button" className="license-action-toolbar-item" disabled={!historyContext || inbox.loading || conversationBusy} onClick={() => void inbox.refresh()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
        {communityAvailable && communityReviews !== null && communityReviews > 0 && <a className="license-action-toolbar-item" href="#/community-manager">Community Manager reviews ({communityReviews})</a>}
        {mode !== "batch" && <>
          {batchAvailable && <button type="button" className="license-action-toolbar-item" onClick={() => { batchEntryRequest.current = crypto.randomUUID(); setMode("batch"); }} disabled={!historyContext || conversationBusy}><MessageSquare size={14} aria-hidden="true" />Draft and review unread</button>}
          <button type="button" className="license-action-toolbar-item" onClick={() => void scanMessages()} disabled={!historyContext || scan.status === "loading" || conversationBusy}>{scan.status === "loading" ? "Scanning…" : scan.data?.run.nextCursor ? "Continue scan" : "Scan unread conversations"}</button>
          {scan.status === "loading" && <button type="button" className="license-action-toolbar-item" onClick={() => { scanController.current?.abort(); setScan(current => ({ ...current, status: "complete" })); }}>Pause after this page</button>}
          {historyContext && <button ref={broadcastTriggerRef} type="button" className="license-action-toolbar-item" disabled={conversationBusy} onClick={() => setMode(mode === "broadcast" ? "inbox" : "broadcast")} aria-pressed={mode === "broadcast"}><Megaphone size={14} aria-hidden="true" />{mode === "broadcast" ? "Back to messages" : "New broadcast"}</button>}
        </>}
      </div>
    </div>
    {mode === "inbox" && <p className="message-coverage-note">Scan unread conversations checks the inbox and prepares local policy suggestions.{batchAvailable ? " Draft and review unread creates AI replies for your review, subject to consent and budget. Neither sends messages." : " Review suggestions before replying."}</p>}
    {mode === "batch" && historyContext ? <MessageDraftBatch key={historyContext.identity} entryRequestId={batchEntryRequest.current} history={historyContext} onClose={() => setMode("inbox")} onSent={() => void inbox.refresh()} /> : mode === "broadcast" && historyContext ? <section ref={broadcastRef} tabIndex={-1} className="message-broadcast-mode" aria-label="New broadcast"><MessageBroadcastPanel key={`${historyContext.identity}:broadcast`} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onClose={() => setMode("inbox")} /></section> : <>

      <div className="message-inbox-split">
        <aside className="message-inbox-list" aria-label="Conversation list">
          {/* Counts reflect the loaded history, including pages already available
              while the rest of the seven-day window is loading. */}
          <nav className="message-inbox-filters" aria-label="Conversation filters">{FILTERS.map(option => <button key={option.id} type="button" className={filter === option.id ? "is-active" : ""} aria-pressed={filter === option.id} onClick={() => setFilter(option.id)}>{option.label}<span title={!inbox.complete ? "History is still loading" : undefined}>{!inbox.complete && !items.length ? "—" : counts[option.id]}</span></button>)}</nav>
          {visibleItems.length === 0 && <div className="message-list-empty"><MessageSquare size={20} aria-hidden="true" /><strong>{inbox.loading ? "Loading recent conversations…" : inbox.error ? "History is incomplete" : !inbox.complete ? "Connect to load recent conversations" : filter === "all" ? "No conversations in the last 7 days" : "No conversations in this view"}</strong><p>{inbox.error ? "Retry before treating this inbox as empty." : "Older conversations are available below. You can also search for an operator."}</p></div>}
          <div className="message-conversation-list">{visibleItems.map(item => <ConversationRow key={item.scanKey} item={item} target={item.licenseId ? targets.get(item.licenseId) : undefined} busy={conversationBusy} selected={selected?.id === item.licenseId && selected?.conversationId === item.conversationId} onSelect={openConversation} />)}</div>
          {inbox.complete && inbox.hasOlder && <Button size="sm" variant="outline" disabled={inbox.loading} onClick={() => void inbox.loadOlder()}>{inbox.loading ? "Loading…" : "Load older conversations"}</Button>}
          {inbox.complete && !inbox.hasOlder && <p className="message-coverage-note">All available history loaded.</p>}
          {scan.status === "idle" && licenses?.licenses?.length ? <details className="message-browse-disclosure"><summary>Browse leased operators</summary><div><p>Search for an operator to open their conversation.</p>{licenses.licenses.filter(license => license.isLeased === true).slice(0, 12).map(license => <button key={license.id} type="button" className="message-search-result" disabled={conversationBusy} onClick={() => openConversation(undefined, license)}><span><strong>{license.alias || "Unnamed operator"}</strong><small>{compactId(license.id)}</small></span><ChevronRight size={15} aria-hidden="true" /></button>)}{targetPagination}</div></details> : null}
        </aside>
        <section className={`message-conversation-panel ${selected ? "has-selection" : ""}`} aria-label={selected ? "Selected conversation" : "Conversation workspace"}>
          {!selectedTarget && <div className="message-conversation-placeholder"><MessageSquare size={24} aria-hidden="true" /><h3>Select a conversation</h3><p>Choose someone from the inbox to read and reply.</p></div>}
          {selectedTarget && historyContext && <><div className="message-conversation-header"><div><Button size="sm" variant="ghost" className="message-back-button" disabled={conversationBusy} onClick={closeConversation}><ArrowLeft size={15} aria-hidden="true" />Back to inbox</Button><h3 ref={headingRef} tabIndex={-1}>{selectedTarget.alias || "Unnamed operator"}</h3><p>ULO conversation · {selectedTarget.alias ? "license alias" : "name not provided"}</p></div><Button size="sm" variant="outline" disabled={conversationBusy || !nextReply} onClick={() => { if (nextReply) openConversation(nextReply, targets.get(nextReply.licenseId ?? "")); }}>Next reply<ChevronRight size={15} aria-hidden="true" /></Button></div><LicenseMessaging key={`${historyContext.identity}:${selectedTarget.id}:${selectedTarget.conversationId ?? "current"}`} licenseId={selectedTarget.id} conversationId={selectedTarget.conversationId} page={selectedTarget.sourcePage ?? licenses?.pagination?.page ?? 1} licenseAlias={selectedTarget.alias} preparedAssist={selectedTarget.preparedAssist} autoAssist={true} onSent={() => void inbox.refresh()} onBusyChange={setConversationBusy} {...historyContext} /></>}
        </section>
      </div>
    </>}
    <span className="sr-only" aria-live="polite">{scanAttempt > 0 && scan.status === "complete" ? `${scan.data?.run.processedCount ?? 0} conversations processed` : ""}</span>
  </div>;
}
