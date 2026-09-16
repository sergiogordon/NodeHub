import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, FileText, LoaderCircle, LockKeyhole, Megaphone, MessageSquare, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { getMessageAssistBatch, type AccountStatus, type LicensesOverview, type MessageAssistBatch, type MessageAssistItem } from "../lib/bff-client";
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

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;

function TargetPicker({ data, missing, loading, selectedId, onSelect, pagination, historyContext }: { data?: LicensesOverview | null; missing: string[]; loading: boolean; selectedId: string | null; onSelect: (license: License) => void; pagination?: ReactNode; historyContext?: HistoryContext }) {
  const [query, setQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchActive = query.trim().length > 0;
  const search = useLicenseDirectorySearch({ query, page: searchPage, pageSize: 20, leasedOnly: true, identity: historyContext?.identity, revision: (historyContext?.revision ?? 0) + retry, enabled: Boolean(historyContext?.identity && searchActive), onUnauthorized: historyContext?.onUnauthorized });
  const pending = searchActive ? !search || search.loading || search.data?.coverage.state === "building" : loading;
  const error = searchActive ? search?.error : missing.includes("licenses.list") ? "The license list could not load. Search by alias or license ID to find an operator directly." : null;
  const matches = searchActive ? search?.data?.licenses ?? [] : (data?.licenses ?? []).filter(license => license.isLeased === true);
  // A partial read returns rows plus a non-empty `missing` list. Rendering that
  // as "no matches" would present an outage as a definite empty result.
  const incomplete = Boolean(searchActive && !error && (search?.partial || (search?.missing?.length ?? 0) > 0));
  // Enter only auto-selects when the account-wide result really is unique; one
  // row on a page of a larger result set is not a unique match.
  const isUniqueMatch = matches.length === 1 && (search?.data?.pagination.totalCount ?? matches.length) <= 1;
  const clear = () => { setQuery(""); setSearchPage(1); searchInput.current?.focus(); };
  return <Card className="message-target-panel">
    <CardHeader><CardTitle>Operators</CardTitle><p className="panel-note mt-1">Find a leased license by alias or ID.</p></CardHeader>
    <CardContent>
      <div className="message-target-controls">
        <label className="message-search-field"><span className="sr-only">Search all licenses by alias or ID</span><Input ref={searchInput} name="license-search" autoComplete="off" aria-label="Search all licenses by alias or ID" aria-controls="message-target-results" type="search" maxLength={120} placeholder="Alias or license ID" value={query} onChange={event => { setQuery(event.target.value); setSearchPage(1); }} onKeyDown={event => { if (event.key === "Escape" && query) { event.preventDefault(); clear(); } if (event.key === "Enter" && !event.nativeEvent.isComposing && !pending && !error && isUniqueMatch) { event.preventDefault(); onSelect(matches[0]); } }} /><Search size={15} aria-hidden="true" /></label>
        {query && <Button size="icon" variant="ghost" aria-label="Clear license search" onClick={clear}><X size={15} aria-hidden="true" /></Button>}
      </div>
      <p className="message-result-status" role="status" aria-live="polite">{searchActive && pending ? "Finding operators…" : searchActive ? `${search?.data?.pagination.totalCount?.toLocaleString() ?? matches.length} matching ${matches.length === 1 ? "license" : "licenses"}` : pending ? "Loading this page…" : `${matches.length} leased licenses on this page`}</p>
      {error && <div className="message-target-empty" role="alert"><p>{error}</p>{searchActive && <Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>Retry search</Button>}</div>}
      {!pending && !error && incomplete && matches.length > 0 && <p className="message-result-status" role="status">Some results could not be loaded, so this list may be incomplete.</p>}
      <div id="message-target-results" className="message-target-list" aria-busy={pending}>
        {matches.map(license => <button key={license.id} type="button" className={`message-target-row ${selectedId === license.id ? "is-selected" : ""}`} aria-pressed={selectedId === license.id} onClick={() => onSelect(license)}><span className="message-target-copy"><strong>{license.alias || "Unnamed license"}</strong><span title={license.id}>{shortId(license.id)}</span></span><ChevronRight size={16} aria-hidden="true" /></button>)}
      </div>
      {!pending && !error && matches.length === 0 && <div className="message-target-empty"><p>{searchActive ? (incomplete ? `Search did not return every result, so “${query.trim()}” may still match. Retry the search.` : `No leased licenses match “${query.trim()}”. Try a shorter alias or part of the ID.`) : "No leased licenses on this page. Search your full inventory above, or try the next page."}</p>{searchActive && incomplete && <Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>Retry search</Button>}{query && <Button variant="ghost" size="sm" onClick={clear}>Clear search</Button>}</div>}
      {searchActive ? <LicenseDirectoryPagination label="Messaging license search" info={search?.data?.pagination} loading={pending} onChange={setSearchPage} /> : pagination}
    </CardContent>
  </Card>;
}

function assistStateLabel(state: MessageAssistItem["state"]) {
  return { ready: "Draft ready", hold: "Review required", unavailable: "Unavailable", no_action: "No reply needed" }[state];
}

function assistStateVariant(state: MessageAssistItem["state"]) {
  return state === "ready" ? "success" as const : state === "hold" ? "warning" as const : "muted" as const;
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
  const counts = {
    ready: items.filter(item => item.state === "ready").length,
    hold: items.filter(item => item.state === "hold").length,
    noAction: items.filter(item => item.state === "no_action").length,
    unavailable: items.filter(item => item.state === "unavailable").length,
  };

  return <Card className="message-assist-queue" aria-label="Verified-context draft queue">
    <CardHeader className="message-panel-header"><div><CardTitle className="flex items-center gap-2"><Sparkles size={16} aria-hidden="true" />Draft queue</CardTitle><p className="panel-note mt-1">Prepare conservative, source-backed replies for the leased licenses on the current returned page. Each target is revalidated independently.</p></div><Badge variant="info">Current page · max 12</Badge></CardHeader>
    <CardContent>
      <div className="message-assist-queue-toolbar"><div className="message-assist-queue-stats" aria-live="polite">{resource?.data ? <><span><strong>{counts.ready}</strong> ready</span><span><strong>{counts.hold}</strong> review</span><span><strong>{counts.noAction}</strong> no action</span><span><strong>{counts.unavailable}</strong> unavailable</span></> : <span>{leasedCount.toLocaleString()} leased target{leasedCount === 1 ? "" : "s"} available on this page</span>}</div><Button size="sm" variant="outline" disabled={!canPrepare || resource?.loading === true} onClick={prepare}>{resource?.loading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}{requested ? "Refresh page drafts" : "Prepare drafts for this page"}</Button></div>
      {loading ? <p role="status" className="loading-line">Loading the returned license page before preparing drafts…</p> : !canPrepare && !requested ? <div className="message-assist-queue-empty" role="status"><LockKeyhole size={16} aria-hidden="true" /><span>{missing.includes("licenses.list") ? "License inventory is unavailable, so NodeHub cannot prepare a draft queue." : "No leased licenses were returned on this provider page."}</span></div> : null}
      {resource?.loading && <p role="status" className="message-assist-queue-progress"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Reading up to 12 targets with a bounded three-at-a-time context window…</p>}
      {resource?.error && !resource.data && <div className="message-assist-queue-error" role="alert"><span>{resource.error}</span><Button size="sm" variant="outline" onClick={prepare}><RefreshCw size={14} aria-hidden="true" />Retry</Button></div>}
      {resource?.data && <div className="message-assist-queue-list" aria-label="Prepared license drafts">{items.length ? items.map(item => { const target = byId.get(item.licenseId); return <article key={item.licenseId} className="message-assist-queue-row"><div className="message-assist-queue-copy"><div className="message-assist-queue-row-heading"><strong>{item.alias || target?.alias || "Unnamed license"}</strong><Badge variant={assistStateVariant(item.state)}>{assistStateLabel(item.state)}</Badge></div><span>{shortId(item.licenseId)} · {item.summary}</span>{item.draft && <p>{item.draft}</p>}</div><Button size="sm" variant={item.state === "ready" ? "default" : "outline"} disabled={!target} onClick={() => target && onSelect({ ...target, preparedAssist: item }, false)}><FileText size={14} aria-hidden="true" />{item.state === "ready" ? "Open draft" : "Open target"}</Button></article>; }) : <div className="message-assist-queue-empty" role="status"><MessageSquare size={16} aria-hidden="true" /><span>No leased targets were returned on this provider page.</span></div>}</div>}
      <p className="message-target-boundary">This queue is intentionally bounded to the current returned provider page. It does not scan thousands of licenses, enumerate an account-wide inbox, or send messages automatically.</p>
    </CardContent>
  </Card>;
}

export function MessagesWorkspace({ data, missing, accountError, onRetryAccount, licenses, licensesMissing = [], licensesLoading = false, targetPagination, historyContext }: { data?: AccountStatus | null; missing: string[]; accountError?: string | null; onRetryAccount?: () => void; licenses?: LicensesOverview | null; licensesMissing?: string[]; licensesLoading?: boolean; targetPagination?: ReactNode; historyContext?: HistoryContext }) {
  const [selectedTarget, setSelectedTarget] = useState<License | null>(null);
  const [autoAssistTargetId, setAutoAssistTargetId] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const conversationHeading = useRef<HTMLHeadingElement>(null);
  const selectedIdentity = useRef(historyContext?.identity);
  useEffect(() => {
    if (selectedIdentity.current !== historyContext?.identity) {
      selectedIdentity.current = historyContext?.identity;
      setSelectedTarget(null);
      setAutoAssistTargetId(null);
      setBroadcastOpen(false);
    }
  }, [historyContext?.identity]);
  const selectTarget = (license: License, autoAssist = false) => {
    setBroadcastOpen(false);
    setSelectedTarget({ ...license, preparedRevision: historyContext?.revision });
    setAutoAssistTargetId(autoAssist ? license.id : null);
    window.requestAnimationFrame(() => conversationHeading.current?.focus({ preventScroll: true }));
  };
  const closeConversation = () => {
    setSelectedTarget(null); setAutoAssistTargetId(null);
    window.requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[name="license-search"]')?.focus());
  };
  const closeBroadcast = () => {
    setBroadcastOpen(false);
    window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-message-broadcast-toggle="true"]')?.focus({ preventScroll: true }));
  };
  return <div className="messages-workspace">
    <div className="message-context-line">
      <p>Private conversations with your operators. Every send starts with your review.</p>
      {data?.optedIn === false && <Badge variant="warning">Messaging opt-in required</Badge>}
      {data?.messaging && !missing.includes("messaging.conversations") && <span>{count(data.messaging.unreadCount)} unread conversations</span>}
      {historyContext && <Button data-message-broadcast-toggle="true" size="sm" variant={broadcastOpen ? "default" : "outline"} aria-pressed={broadcastOpen} onClick={() => broadcastOpen ? closeBroadcast() : setBroadcastOpen(true)}><Megaphone size={14} aria-hidden="true" />Broadcast to ULOs</Button>}
    </div>
    {accountError && <div className="message-context-line" role="status">
      <p>Account-level signals are unavailable right now. Operator search and conversations below are unaffected.</p>
      {onRetryAccount && <Button size="sm" variant="outline" onClick={onRetryAccount}><RefreshCw size={14} aria-hidden="true" />Retry account summary</Button>}
    </div>}
    <div className={`message-workbench ${broadcastOpen ? "has-broadcast" : selectedTarget ? "has-conversation" : ""}`}>
      <TargetPicker data={licenses} missing={licensesMissing} loading={licensesLoading} selectedId={selectedTarget?.id ?? null} onSelect={selectTarget} pagination={targetPagination} historyContext={historyContext} />
      <section className="message-target-workspace" aria-label="Selected license messaging">
        {historyContext && broadcastOpen ? <MessageBroadcastPanel key={`${historyContext.identity}:broadcast`} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onClose={closeBroadcast} /> : selectedTarget && historyContext ? <>
          <div className="message-target-workspace-header"><div><Button className="message-back-button" variant="ghost" size="sm" onClick={closeConversation}><ArrowLeft size={15} aria-hidden="true" />Operators</Button><h2 ref={conversationHeading} tabIndex={-1}>{selectedTarget.alias || "Unnamed license"}</h2><p className="panel-note">{shortId(selectedTarget.id)}</p></div><Button variant="ghost" size="icon" aria-label="Close conversation" onClick={closeConversation}><X size={17} aria-hidden="true" /></Button></div>
          <LicenseMessaging key={`${historyContext.identity}:${selectedTarget.id}`} licenseId={selectedTarget.id} page={selectedTarget.sourcePage ?? licenses?.pagination?.page ?? 1} licenseAlias={selectedTarget.alias} preparedAssist={selectedTarget.preparedRevision === historyContext.revision ? selectedTarget.preparedAssist : undefined} autoAssist={autoAssistTargetId === selectedTarget.id} {...historyContext} />
        </> : <div className="message-start-state"><MessageSquare size={32} aria-hidden="true" /><h2>Your next conversation starts here</h2><p>Search for an operator’s license, then select it to read or write a message.</p><span>Drafts stay in this browser. Nothing sends automatically.</span></div>}
      </section>
    </div>
    {historyContext && <details className="message-batch-disclosure"><summary><Sparkles size={15} aria-hidden="true" />Prepare replies for this inventory page<span>Optional · review each draft</span></summary><MessageAssistQueue data={licenses} missing={licensesMissing} loading={licensesLoading} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onSelect={selectTarget} /></details>}
  </div>;
}
