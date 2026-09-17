import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ChevronRight, FileText, FolderOpen, LoaderCircle, LockKeyhole, Megaphone, MessageSquare, RefreshCw, Search, ShieldAlert, Sparkles, X } from "lucide-react";
import { getMessageAssistBatch, type AccountStatus, type LicensesOverview, type MessageAssistBatch, type MessageAssistItem, type MessageAssistState } from "../lib/bff-client";
import { formatTimestampUtc } from "../lib/reward-format";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { LicenseMessaging } from "./license-messaging";
import { MessageBroadcastPanel } from "./messages-broadcast";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type License = NonNullable<LicensesOverview["licenses"]>[number] & { preparedAssist?: MessageAssistItem; preparedRevision?: number };

// Messages is one workspace with three exclusive modes. Inbox is the default,
// selecting an operator opens the conversation, and broadcast is its own
// full-width mode so a one-to-one review is never rendered beside an
// account-wide send.
type MessagesMode = "inbox" | "conversation" | "broadcast";

// The inbox unmounts while a conversation or broadcast is open, so the query
// lives in the workspace: returning to the inbox lands on the same search the
// operator left, not an empty field.
type OperatorSearchState = { query: string; page: number; retry: number; onQuery: (value: string) => void; onPage: (value: number) => void; onRetry: () => void };

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const messageActivity = (value: string | null | undefined) => {
  const formatted = formatTimestampUtc(value);
  return formatted === "—" ? "not reported" : `${formatted} UTC`;
};
const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
const CONFIDENCE_LABELS: Record<MessageAssistItem["confidence"], string> = { high: "High confidence", medium: "Medium confidence", none: "No confidence recorded" };
const LATEST_FROM_LABELS: Record<MessageAssistItem["context"]["latestFrom"], string> = { ulo: "the ULO", you: "you", none: "no messages" };

// Triage groups a prepared batch by the next action for the operator, in the
// order that work should be picked up. An assist state this build does not know
// yet lands in review-required instead of being presented as a ready draft.
const ASSIST_BUCKETS = [
  { key: "escalation", label: "Escalation recommended", short: "escalation", variant: "warning", icon: ShieldAlert },
  { key: "hold", label: "Review required", short: "review", variant: "warning", icon: AlertTriangle },
  { key: "ready", label: "Draft ready", short: "ready", variant: "success", icon: FileText },
  { key: "unavailable", label: "Unavailable", short: "unavailable", variant: "muted", icon: LockKeyhole },
  { key: "no_action", label: "No reply needed", short: "no action", variant: "muted", icon: MessageSquare },
] as const;
type AssistBucket = typeof ASSIST_BUCKETS[number];
const ASSIST_BUCKET_BY_KEY = new Map<string, AssistBucket>(ASSIST_BUCKETS.map(bucket => [bucket.key, bucket] as const));
const assistBucket = (state: MessageAssistState | string): AssistBucket => ASSIST_BUCKET_BY_KEY.get(state) ?? ASSIST_BUCKETS[1];

// The escalation payload names the facts the ULO has to supply. NodeHub never
// invents a value for them, so the queue only asks for what policy requested.
const ESCALATION_FACT_LABELS: Record<string, string> = {
  account_email: "the email address on the Unetwork account",
  license_id: "the license ID",
  device_or_app_version: "the device and app version",
  country_or_carrier: "the country and carrier",
  issue_start: "the date the issue started",
  steps_attempted: "the steps already attempted",
  screenshot_or_transaction_reference: "a screenshot or transaction reference",
};
const escalationFactLabel = (fact: string) => ESCALATION_FACT_LABELS[fact] ?? fact.replaceAll("_", " ");

function OperatorSearch({ search: state, selectedId, onSelect, historyContext, focusOnMount = false }: { search: OperatorSearchState; selectedId: string | null; onSelect: (license: License) => void; historyContext?: HistoryContext; focusOnMount?: boolean }) {
  const { query } = state;
  const searchInput = useRef<HTMLInputElement>(null);
  // Returning from a conversation must land on the search control, and the
  // check runs in the same task as the click, so focus in the commit phase
  // rather than the next animation frame.
  useLayoutEffect(() => {
    if (focusOnMount) searchInput.current?.focus();
  }, [focusOnMount]);
  const searchActive = query.trim().length > 0;
  const search = useLicenseDirectorySearch({ query, page: state.page, pageSize: 20, leasedOnly: true, identity: historyContext?.identity, revision: (historyContext?.revision ?? 0) + state.retry, enabled: Boolean(historyContext?.identity && searchActive), onUnauthorized: historyContext?.onUnauthorized });
  const pending = searchActive && (!search || search.loading || search.data?.coverage.state === "building");
  const error = searchActive ? search?.error : null;
  const total = search?.data?.pagination.totalCount ?? 0;
  const matches = searchActive ? search?.data?.licenses ?? [] : [];
  // A partial read returns rows plus a non-empty `missing` list. Rendering that
  // as "no matches" would present an outage as a definite empty result.
  const incomplete = Boolean(searchActive && !error && (search?.partial || (search?.missing?.length ?? 0) > 0));
  // Enter only auto-selects when the account-wide result really is unique; one
  // row on a page of a larger result set is not a unique match.
  const isUniqueMatch = matches.length === 1 && total <= 1;
  const clear = () => { state.onQuery(""); state.onPage(1); searchInput.current?.focus(); };
  return <Card className="message-target-panel">
    <CardHeader className="message-panel-header"><div><CardTitle className="flex items-center gap-2"><Search size={16} aria-hidden="true" />Operators</CardTitle><p className="panel-note mt-1">Search every leased license on this account by alias or license ID. The account-wide index is reused, so a known operator never has to be found page by page.</p></div></CardHeader>
    <CardContent>
      <div className="message-target-controls">
        <label className="message-search-field"><span className="sr-only">Search all licenses by alias or ID</span><Input ref={searchInput} name="license-search" autoComplete="off" aria-label="Search all licenses by alias or ID" aria-controls="message-target-results" type="search" maxLength={120} placeholder="Alias or license ID" value={query} onChange={event => { state.onQuery(event.target.value); state.onPage(1); }} onKeyDown={event => { if (event.key === "Escape" && query) { event.preventDefault(); clear(); } if (event.key === "Enter" && !event.nativeEvent.isComposing && !pending && !error && isUniqueMatch) { event.preventDefault(); onSelect(matches[0]); } }} /><Search size={15} aria-hidden="true" /></label>
        {query && <Button size="icon" variant="ghost" aria-label="Clear license search" onClick={clear}><X size={15} aria-hidden="true" /></Button>}
      </div>
      {searchActive ? <>
        <p className="message-result-status" role="status" aria-live="polite">{pending ? "Finding operators…" : `${total.toLocaleString()} matching ${total === 1 ? "license" : "licenses"}`}</p>
        {error && <div className="message-target-empty" role="alert"><p>{error}</p><Button size="sm" variant="outline" onClick={state.onRetry}>Retry search</Button></div>}
        {!pending && !error && incomplete && matches.length > 0 && <p className="message-result-status" role="status">Some results could not be loaded, so this list may be incomplete.</p>}
        {!pending && !error && matches.length === 0 && <div className="message-target-empty"><p>{incomplete ? `Search did not return every result, so “${query.trim()}” may still match. Retry the search.` : `No leased licenses match “${query.trim()}”. Try a shorter alias or part of the ID.`}</p>{incomplete && <Button size="sm" variant="outline" onClick={state.onRetry}>Retry search</Button>}<Button variant="ghost" size="sm" onClick={clear}>Clear search</Button></div>}
      </> : <p className="message-target-idle">Type an alias or license ID to search the whole account directory. Selecting a result opens the conversation workspace.</p>}
      <div id="message-target-results" className="message-target-list" aria-busy={pending}>
        {matches.map(license => <button key={license.id} type="button" className={`message-target-row ${selectedId === license.id ? "is-selected" : ""}`} aria-pressed={selectedId === license.id} onClick={() => onSelect(license)}><span className="message-target-copy"><strong>{license.alias || "Unnamed license"}</strong><span title={license.id}>{shortId(license.id)}</span></span><ChevronRight size={16} aria-hidden="true" /></button>)}
      </div>
      {searchActive && <LicenseDirectoryPagination label="Messaging license search" info={search?.data?.pagination} loading={pending} onChange={state.onPage} />}
    </CardContent>
  </Card>;
}

function LeasedOperatorBrowser({ data, missing, loading, selectedId, onSelect, pagination }: { data?: LicensesOverview | null; missing: string[]; loading: boolean; selectedId: string | null; onSelect: (license: License) => void; pagination?: ReactNode }) {
  const inventory = data?.licenses ?? [];
  const leased = inventory.filter(license => license.isLeased === true);
  const failed = missing.includes("licenses.list");
  const pending = loading && !data;
  const status = pending ? "Loading the provider page…" : failed ? "Provider page unavailable" : `${leased.length.toLocaleString()} on this page`;
  return <details className="message-browse-disclosure">
    <summary><FolderOpen size={15} aria-hidden="true" />Browse leased operators<span>{status}</span></summary>
    <div className="message-browse-body">
      <p className="panel-note">This fallback lists one provider page of leased licenses. Search above to reach any leased license on the account without paging.</p>
      {failed && !pending ? <div className="message-target-empty" role="alert"><p>The leased license list could not load. Search the account directory above, or reload this page.</p></div> : <>
        <div className="message-target-list" aria-busy={pending}>
          {leased.map(license => <button key={license.id} type="button" className={`message-target-row ${selectedId === license.id ? "is-selected" : ""}`} aria-pressed={selectedId === license.id} onClick={() => onSelect(license)}><span className="message-target-copy"><strong>{license.alias || "Unnamed license"}</strong><span title={license.id}>{shortId(license.id)}</span></span><ChevronRight size={16} aria-hidden="true" /></button>)}
        </div>
        {pending && <p className="message-result-status" role="status">Loading the current provider page…</p>}
        {!pending && leased.length === 0 && <div className="message-target-empty"><p>No leased licenses on this provider page. Search the account directory above, or try another page.</p></div>}
      </>}
      {pagination}
    </div>
  </details>;
}

function AssistQueueRow({ item, target, onSelect }: { item: MessageAssistItem; target?: License; onSelect: (license: License, autoAssist?: boolean) => void }) {
  const bucket = assistBucket(item.state);
  const escalation = item.escalation;
  const requestedFacts = escalation?.requestedFacts ?? [];
  const verifiedFacts = escalation?.verifiedFacts ?? [];
  const ready = item.state === "ready" && Boolean(item.draft);
  return <article className="message-assist-queue-row">
    <div className="message-assist-queue-copy">
      <div className="message-assist-queue-row-heading"><strong>{item.alias || target?.alias || "Unnamed license"}</strong><Badge variant={bucket.variant}>{bucket.label}</Badge>{item.risk === "review" && item.state !== "hold" && item.state !== "escalation" && <Badge variant="muted">Review before send</Badge>}</div>
      <span>{shortId(item.licenseId)} · {item.summary}</span>
      {ready && item.draft && <p>{item.draft}</p>}
      {escalation && <div className="message-assist-queue-escalation" role="note">
        <ShieldAlert size={14} aria-hidden="true" />
        <div>
          <p>Unetwork&apos;s own support team owns this case. NodeHub has not contacted them.</p>
          {requestedFacts.length > 0 && <p className="message-assist-queue-escalation-facts">Ask the ULO for {requestedFacts.map(escalationFactLabel).join(", ")}.</p>}
        </div>
      </div>}
      <details className="message-assist-queue-why">
        <summary>Why this suggestion</summary>
        <div className="message-assist-queue-why-body">
          <p className="message-assist-limitations">{CONFIDENCE_LABELS[item.confidence]}{item.reasonCode ? ` · Reason code ${item.reasonCode}` : ""} · considered {item.context.consideredMessageCount.toLocaleString()} of {item.context.returnedMessageCount.toLocaleString()} returned messages, latest from {LATEST_FROM_LABELS[item.context.latestFrom]}</p>
          {item.evidence.length > 0 && <div className="message-assist-evidence"><div className="message-assist-section-label">Verified context used</div><dl>{item.evidence.map(evidence => <div key={`${evidence.label}:${evidence.value}`}><dt>{evidence.label}</dt><dd>{evidence.value}</dd></div>)}</dl></div>}
          {verifiedFacts.length > 0 && <div className="message-assist-evidence"><div className="message-assist-section-label">Verified from this account</div><dl>{verifiedFacts.map(fact => <div key={`${fact.label}:${fact.value}`}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl></div>}
          {escalation && <p className="message-assist-limitations">Escalation destination: {escalation.destination}{escalation.reasonCode ? ` · ${escalation.reasonCode}` : ""}</p>}
          {item.limitations.length > 0 && <div><div className="message-assist-section-label">Limitations</div><ul className="message-assist-queue-why-list">{item.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul></div>}
        </div>
      </details>
    </div>
    <Button size="sm" variant={ready ? "default" : "outline"} disabled={!target} onClick={() => target && onSelect({ ...target, preparedAssist: item }, false)}><FileText size={14} aria-hidden="true" />{ready ? "Open draft" : item.state === "escalation" ? "Open conversation" : "Open target"}</Button>
  </article>;
}

function MessageAssistQueue({ data, missing, loading, identity, revision, onUnauthorized, onSelect }: { data?: LicensesOverview | null; missing: string[]; loading: boolean; identity: string; revision: number; onUnauthorized: () => void; onSelect: (license: License, autoAssist?: boolean) => void }) {
  const page = data?.pagination?.page ?? 1;
  const [requested, setRequested] = useState(false);
  const [retry, setRetry] = useState(0);
  const [resource, setResource] = useState<Resource<MessageAssistBatch> | null>(null);
  const key = [identity, page, revision, retry].join(":");
  const inventory = data?.licenses ?? [];
  const byId = useMemo(() => new Map(inventory.map(license => [license.id, license])), [inventory]);
  const leasedCount = inventory.filter(license => license.isLeased === true).length;
  const canPrepare = !loading && !missing.includes("licenses.list") && leasedCount > 0;

  useEffect(() => {
    if (!requested) return;
    return startResourceRead(key, signal => getMessageAssistBatch(page, 12, undefined, signal), setResource, onUnauthorized);
  }, [key, onUnauthorized, page, requested]);
  useEffect(() => {
    setRequested(false);
    setRetry(0);
    setResource(null);
  }, [identity, revision, page]);

  const prepare = () => {
    if (!canPrepare) return;
    setRequested(true);
    setRetry(value => value + 1);
    setResource(null);
  };
  const items = resource?.data?.items ?? [];
  const groups = ASSIST_BUCKETS.map(bucket => ({ bucket, items: items.filter(item => assistBucket(item.state).key === bucket.key) }));

  return <Card className="message-assist-queue" aria-label="Reply triage queue">
    <CardHeader className="message-panel-header"><div><CardTitle className="flex items-center gap-2"><Sparkles size={16} aria-hidden="true" />Reply triage queue</CardTitle><p className="panel-note mt-1">Prepare conservative, source-backed replies for the leased licenses on the current returned page. Each target is revalidated independently.</p></div><Badge variant="info">Current page · max 12</Badge></CardHeader>
    <CardContent>
      <div className="message-assist-queue-toolbar"><div className="message-assist-queue-stats" aria-live="polite">{resource?.data ? groups.map(({ bucket, items: bucketItems }) => <span key={bucket.key}><strong>{bucketItems.length}</strong> {bucket.short}</span>) : <span>{leasedCount.toLocaleString()} leased target{leasedCount === 1 ? "" : "s"} available on this page</span>}</div><Button size="sm" variant="outline" disabled={!canPrepare || resource?.loading === true} onClick={prepare}>{resource?.loading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}{requested ? "Refresh this queue" : "Prepare replies for this queue"}</Button></div>
      {loading ? <p role="status" className="loading-line">Loading the returned license page before preparing replies…</p> : !canPrepare && !requested ? <div className="message-assist-queue-empty" role="status"><LockKeyhole size={16} aria-hidden="true" /><span>{missing.includes("licenses.list") ? "License inventory is unavailable, so NodeHub cannot prepare a reply queue." : "No leased licenses were returned on this provider page."}</span></div> : null}
      {resource?.loading && <p role="status" className="message-assist-queue-progress"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Reading up to 12 targets with a bounded three-at-a-time context window…</p>}
      {resource?.error && !resource.data && <div className="message-assist-queue-error" role="alert"><span>{resource.error}</span><Button size="sm" variant="outline" onClick={prepare}><RefreshCw size={14} aria-hidden="true" />Retry</Button></div>}
      {resource?.data && <div className="message-assist-queue-list" aria-label="Prepared replies">{items.length ? groups.map(({ bucket, items: bucketItems }) => {
        const Icon = bucket.icon;
        return <section key={bucket.key} className="message-assist-group" aria-labelledby={`message-assist-group-${bucket.key}`}>
          <h3 id={`message-assist-group-${bucket.key}`} className="message-assist-group-heading"><Icon size={14} aria-hidden="true" />{bucket.label}<span className="message-assist-group-count">{bucketItems.length.toLocaleString()}</span></h3>
          {bucketItems.length ? <div className="message-assist-group-rows">{bucketItems.map(item => <AssistQueueRow key={item.licenseId} item={item} target={byId.get(item.licenseId)} onSelect={onSelect} />)}</div> : <p className="message-assist-group-empty">None in this queue.</p>}
        </section>;
      }) : <div className="message-assist-queue-empty" role="status"><MessageSquare size={16} aria-hidden="true" /><span>No leased targets were returned on this provider page.</span></div>}</div>}
      <p className="message-target-boundary">This queue is intentionally bounded to the current returned provider page. It does not scan thousands of licenses, enumerate an account-wide inbox, or send messages automatically.</p>
    </CardContent>
  </Card>;
}

export function MessagesWorkspace({ data, missing, accountError, onRetryAccount, licenses, licensesMissing = [], licensesLoading = false, targetPagination, historyContext }: { data?: AccountStatus | null; missing: string[]; accountError?: string | null; onRetryAccount?: () => void; licenses?: LicensesOverview | null; licensesMissing?: string[]; licensesLoading?: boolean; targetPagination?: ReactNode; historyContext?: HistoryContext }) {
  const [selectedTarget, setSelectedTarget] = useState<License | null>(null);
  const [autoAssistTargetId, setAutoAssistTargetId] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [searchRetry, setSearchRetry] = useState(0);
  const [focusSearchOnReturn, setFocusSearchOnReturn] = useState(false);
  const focusHeadingOnMount = useRef(false);
  // A callback ref focuses in the same commit as the mode change, so opening a
  // conversation moves focus without waiting for the next animation frame.
  const attachConversationHeading = useCallback((node: HTMLHeadingElement | null) => {
    if (node && focusHeadingOnMount.current) {
      focusHeadingOnMount.current = false;
      node.focus({ preventScroll: true });
    }
  }, []);
  const selectedIdentity = useRef(historyContext?.identity);
  useEffect(() => {
    if (focusSearchOnReturn) setFocusSearchOnReturn(false);
  }, [focusSearchOnReturn]);
  useEffect(() => {
    if (selectedIdentity.current !== historyContext?.identity) {
      selectedIdentity.current = historyContext?.identity;
      setSelectedTarget(null);
      setAutoAssistTargetId(null);
      setBroadcastOpen(false);
      setSearchQuery("");
      setSearchPage(1);
      setSearchRetry(0);
      setFocusSearchOnReturn(false);
    }
  }, [historyContext?.identity]);
  // Exactly one mode renders at a time: broadcast wins over a selected
  // conversation so an account-wide send is never reviewed beside it, and the
  // inbox is what remains when nothing is open.
  const mode: MessagesMode = historyContext && broadcastOpen ? "broadcast" : historyContext && selectedTarget ? "conversation" : "inbox";
  const selectTarget = (license: License, autoAssist = false) => {
    setBroadcastOpen(false);
    setSelectedTarget({ ...license, preparedRevision: historyContext?.revision });
    setAutoAssistTargetId(autoAssist ? license.id : null);
    focusHeadingOnMount.current = true;
  };
  const closeConversation = () => {
    setFocusSearchOnReturn(true);
    setSelectedTarget(null); setAutoAssistTargetId(null);
  };
  const closeBroadcast = () => {
    setBroadcastOpen(false);
    window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-message-broadcast-toggle="true"]')?.focus({ preventScroll: true }));
  };
  return <div className="messages-workspace" data-message-mode={mode}>
    <div className="message-context-line">
      <p>Private conversations with your operators. Every send starts with your review.</p>
      {data?.optedIn === false && <Badge variant="warning">Messaging opt-in required</Badge>}
      {data?.messaging && !missing.includes("messaging.conversations") && <span>{count(data.messaging.conversationCount)} {data.messaging.conversationCount === 1 ? "conversation" : "conversations"} · {count(data.messaging.unreadCount)} unread · Last activity {messageActivity(data.messaging.lastMessageAt)}</span>}
      {historyContext && <Button data-message-broadcast-toggle="true" size="sm" variant={mode === "broadcast" ? "default" : "outline"} aria-pressed={mode === "broadcast"} onClick={() => mode === "broadcast" ? closeBroadcast() : setBroadcastOpen(true)}><Megaphone size={14} aria-hidden="true" />Broadcast to ULOs</Button>}
    </div>
    {accountError && <div className="message-context-line" role="status">
      <p>Account-level signals are unavailable right now. Operator search and conversations below are unaffected.</p>
      {onRetryAccount && <Button size="sm" variant="outline" onClick={onRetryAccount}><RefreshCw size={14} aria-hidden="true" />Retry account summary</Button>}
    </div>}
    {mode === "inbox" && <section className="message-inbox" aria-label="Support inbox">
      <h2>Support inbox</h2>
      <p className="message-mode-note">Search by alias or license ID, triage the reply queue, then open one conversation at a time. Nothing sends automatically.</p>
      <OperatorSearch search={{ query: searchQuery, page: searchPage, retry: searchRetry, onQuery: setSearchQuery, onPage: setSearchPage, onRetry: () => setSearchRetry(value => value + 1) }} selectedId={null} onSelect={selectTarget} historyContext={historyContext} focusOnMount={focusSearchOnReturn} />
      {historyContext && <MessageAssistQueue data={licenses} missing={licensesMissing} loading={licensesLoading} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onSelect={selectTarget} />}
      <LeasedOperatorBrowser data={licenses} missing={licensesMissing} loading={licensesLoading} selectedId={null} onSelect={selectTarget} pagination={targetPagination} />
    </section>}
    {mode === "conversation" && selectedTarget && historyContext && <section className="message-target-workspace" aria-label="Conversation with the selected operator">
      <div className="message-target-workspace-header"><div><Button className="message-back-button" variant="ghost" size="sm" onClick={closeConversation}><ArrowLeft size={15} aria-hidden="true" />Operators</Button><h2 ref={attachConversationHeading} tabIndex={-1}>{selectedTarget.alias || "Unnamed license"}</h2><p className="panel-note">{shortId(selectedTarget.id)}</p></div><Button variant="ghost" size="icon" aria-label="Close conversation" onClick={closeConversation}><X size={17} aria-hidden="true" /></Button></div>
      <LicenseMessaging key={`${historyContext.identity}:${selectedTarget.id}`} licenseId={selectedTarget.id} page={selectedTarget.sourcePage ?? licenses?.pagination?.page ?? 1} licenseAlias={selectedTarget.alias} preparedAssist={selectedTarget.preparedRevision === historyContext.revision ? selectedTarget.preparedAssist : undefined} autoAssist={autoAssistTargetId === selectedTarget.id} {...historyContext} />
    </section>}
    {mode === "broadcast" && historyContext && <section className="message-broadcast-mode" aria-label="Broadcast to ULOs">
      <MessageBroadcastPanel key={`${historyContext.identity}:broadcast`} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onClose={closeBroadcast} />
    </section>}
  </div>;
}
