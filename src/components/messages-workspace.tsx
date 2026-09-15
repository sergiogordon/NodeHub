import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, Bell, CheckCircle2, ChevronRight, Clock3, FileText, LoaderCircle, LockKeyhole, MessageSquare, RefreshCw, Search, Settings2, Sparkles, X } from "lucide-react";
import { getMessageAssistBatch, type AccountStatus, type LicensesOverview, type MessageAssistBatch, type MessageAssistItem } from "../lib/bff-client";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { operatorContextHref } from "../lib/operator-context";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { LicenseMessaging } from "./license-messaging";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type License = NonNullable<LicensesOverview["licenses"]>[number] & { preparedAssist?: MessageAssistItem; preparedRevision?: number };

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;

function TargetPicker({ data, missing, loading, selectedId, onSelect, pagination, historyContext }: { data?: LicensesOverview | null; missing: string[]; loading: boolean; selectedId: string | null; onSelect: (license: License) => void; pagination?: ReactNode; historyContext?: HistoryContext }) {
  const [query, setQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [leasedOnly, setLeasedOnly] = useState(true);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const search = useLicenseDirectorySearch({ query, page: searchPage, leasedOnly, identity: historyContext?.identity, revision: historyContext?.revision, enabled: Boolean(historyContext?.identity && query.trim()), onUnauthorized: historyContext?.onUnauthorized });
  const searchActive = normalizedQuery.length > 0;
  // A durable index answers with `coverage.state: "building"` while it is assembled
  // across invocations, which is progress rather than an empty result set.
  const searchPending = searchActive && (!search || search.loading || search.data?.coverage.state === "building");
  const searchUnavailable = searchActive && Boolean(search?.error && !search.data);
  const inventory = searchActive ? (search?.data?.licenses ?? []) : data?.licenses ?? [];
  const matches = useMemo(() => inventory.filter(license => {
    if (!searchActive && leasedOnly && license.isLeased !== true) return false;
    if (!normalizedQuery) return true;
    return [license.alias, license.id, license.nodeId, license.deviceName].some(value => value?.toLocaleLowerCase().includes(normalizedQuery));
  }), [inventory, leasedOnly, normalizedQuery, searchActive]);
  useEffect(() => { setSearchPage(1); }, [leasedOnly, normalizedQuery]);
  const visibleMatches = searchActive ? matches : matches.slice(0, 12);
  return <Card className="message-target-panel">
    <CardHeader className="message-panel-header"><div><CardTitle>Find a license to message</CardTitle><p className="panel-note mt-1">Choose an active lease to open its verified ULO conversation without leaving this workspace.</p></div><Badge variant={loading || searchPending ? "muted" : "info"}>{loading ? "Loading inventory" : searchPending ? "Searching all licenses" : searchActive ? `${search?.data?.pagination.totalCount?.toLocaleString() ?? 0} matches` : `${matches.length.toLocaleString()} shown`}</Badge></CardHeader>
    <CardContent>
      <div className="message-target-controls">
        <label className="message-search-field"><span className="sr-only">Search all licenses by alias, ID, node, or device</span><Input name="license-search" autoComplete="off" aria-label="Search all licenses by alias, ID, node, or device" type="search" placeholder="Search all licenses by alias or last 4" value={query} onChange={event => { setQuery(event.target.value); setSearchPage(1); }} /><Search size={15} aria-hidden="true" /></label>
        <Button size="sm" variant={leasedOnly ? "default" : "outline"} aria-pressed={leasedOnly} onClick={() => setLeasedOnly(value => !value)}><LockKeyhole size={14} aria-hidden="true" />{leasedOnly ? "Leased only" : "All returned"}</Button>
        {query && <Button size="icon" variant="ghost" aria-label="Clear license search" onClick={() => setQuery("")}><X size={15} aria-hidden="true" /></Button>}
      </div>
      {loading && !searchActive ? <p role="status" className="loading-line">Loading the returned license page…</p> : searchPending ? <p role="status" className="loading-line">Searching the complete provider-reported inventory…</p> : searchUnavailable ? <div className="message-target-empty" role="status"><LockKeyhole size={17} aria-hidden="true" /><p>The complete license search is temporarily unavailable. Clear the query to browse the loaded page.</p></div> : missing.includes("licenses.list") || !data ? <div className="message-target-empty" role="status"><LockKeyhole size={17} aria-hidden="true" /><p>License inventory is unavailable, so NodeHub cannot safely select a messaging target.</p></div> : matches.length ? <div className="message-target-list" aria-label={searchActive ? "Complete inventory license targets" : "Returned license targets"}>{visibleMatches.map(license => <button key={license.id} type="button" className={`message-target-row ${selectedId === license.id ? "is-selected" : ""}`} aria-pressed={selectedId === license.id} onClick={() => onSelect(license)}><span className="message-target-copy"><strong>{license.alias || "Unnamed license"}</strong><span>{shortId(license.id)}{license.deviceName ? ` · ${license.deviceName}` : ""}</span></span><span className="message-target-facts"><Badge variant={license.isLeased === true ? "success" : "muted"}>{license.isLeased === true ? "Leased" : "Not leased"}</Badge><span>Ends {formatDate(license.leaseTo)}</span><ChevronRight size={15} aria-hidden="true" /></span></button>)}</div> : <div className="message-target-empty" role="status"><MessageSquare size={17} aria-hidden="true" /><p>{inventory.length ? `No ${searchActive ? "indexed" : "returned"} license matches this target filter.` : "No licenses were returned for this account."}</p></div>}
      {!searchActive && matches.length > 12 && <p className="panel-note mt-3">Showing the first 12 matches on this returned page. Search by alias or the last 4 characters to query the complete inventory.</p>}
      {searchActive ? <LicenseDirectoryPagination label="Messaging license search" info={search?.data?.pagination} loading={Boolean(search?.loading)} onChange={setSearchPage} /> : pagination}
      <p className="message-target-boundary">Typing a query searches the complete account-scoped provider inventory through NodeHub’s server index. Results stay paginated in the browser for fast rendering.</p>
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

export function MessagesWorkspace({ data, missing, licenses, licensesMissing = [], licensesLoading = false, targetPagination, historyContext }: { data: AccountStatus; missing: string[]; licenses?: LicensesOverview | null; licensesMissing?: string[]; licensesLoading?: boolean; targetPagination?: ReactNode; historyContext?: HistoryContext }) {
  const messaging = data.messaging;
  const unavailable = missing.includes("messaging.conversations") || !messaging;
  const preference = data.optedIn == null ? "—" : data.optedIn ? "Enabled" : "Not enabled";
  const [selectedTarget, setSelectedTarget] = useState<License | null>(null);
  const [autoAssistTargetId, setAutoAssistTargetId] = useState<string | null>(null);
  useEffect(() => {
    const current = selectedTarget && licenses?.licenses?.find(license => license.id === selectedTarget.id);
    if (selectedTarget && selectedTarget.isLeased !== true && current?.isLeased !== true) { setSelectedTarget(null); setAutoAssistTargetId(null); }
  }, [licenses, selectedTarget]);
  const selectTarget = (license: License, autoAssist = false) => { setSelectedTarget({ ...license, preparedRevision: historyContext?.revision }); setAutoAssistTargetId(autoAssist ? license.id : null); };
  return <div className="space-y-5">
    <MetricStrip label="Messaging summary" items={[
      { label: "Conversations", value: unavailable ? "—" : count(messaging?.conversationCount), details: [unavailable ? "Not returned" : "Account summary"] },
      { label: "Unread", value: unavailable ? "—" : count(messaging?.unreadCount), details: ["Conversation counts only"] },
      { label: "Last activity", value: unavailable ? "—" : formatTimestampUtc(messaging?.lastMessageAt), details: ["Provider timestamp"] },
      { label: "Messaging preference", value: preference, details: ["Opt-in state"] },
    ]} />

    <div className="messages-grid">
      <Card className="message-center-panel"><CardHeader className="message-panel-header"><div><CardTitle>Message operations</CardTitle><p className="panel-note mt-1">Account counts provide orientation; a selected active lease provides the safe target boundary for conversation content.</p></div><Badge variant={unavailable ? "muted" : "info"}>{unavailable ? "Unavailable" : "Account counts"}</Badge></CardHeader><CardContent>
        <div className="message-empty-state" role={unavailable ? "status" : "note"}><span className="message-empty-icon" aria-hidden="true"><MessageSquare size={22} /></span><div><h3>{unavailable ? "Message counts are unavailable" : "Choose a license to open its conversation"}</h3><p id="messages-content-boundary">{unavailable ? "The provider did not return conversation summaries for this account. NodeHub will not fill the inbox with placeholders." : "The account summary does not safely identify individual conversations. Use the target finder below to open a verified lease-scoped conversation."}</p></div></div>
        <div className="message-action-row"><Button variant="outline" disabled title="The account-wide conversation list is not in the verified projection" aria-describedby="messages-content-boundary"><MessageSquare size={14} aria-hidden="true" />Open account inbox</Button><Button variant="outline" disabled title="A lease-scoped mark-read contract is not verified" aria-describedby="messages-content-boundary"><Bell size={14} aria-hidden="true" />Mark as read</Button><a className="section-link" href="#/licenses">Open full inventory <ArrowRight size={14} aria-hidden="true" /></a></div>
      </CardContent></Card>
      <Card className="message-status-panel"><CardHeader><CardTitle>Messaging status</CardTitle><p className="panel-note mt-1">The account signals NodeHub can safely display today.</p></CardHeader><CardContent><dl className="message-status-list"><div><dt><CheckCircle2 size={15} aria-hidden="true" />Unread count</dt><dd>{unavailable ? "Not reported" : count(messaging?.unreadCount)}</dd></div><div><dt><Clock3 size={15} aria-hidden="true" />Last activity</dt><dd>{unavailable ? "Not reported" : formatTimestampUtc(messaging?.lastMessageAt)}</dd></div><div><dt><Settings2 size={15} aria-hidden="true" />Opt-in preference</dt><dd>{preference}</dd></div></dl><p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">Opt-in state is a provider read. Changing it remains disabled until mutation authorization and readback are verified.</p></CardContent></Card>
    </div>

    {historyContext && <MessageAssistQueue data={licenses} missing={licensesMissing} loading={licensesLoading} identity={historyContext.identity} revision={historyContext.revision} onUnauthorized={historyContext.onUnauthorized} onSelect={selectTarget} />}
    <TargetPicker data={licenses} missing={licensesMissing} loading={licensesLoading} selectedId={selectedTarget?.id ?? null} onSelect={selectTarget} pagination={targetPagination} historyContext={historyContext} />
    {selectedTarget && historyContext && <section className="message-target-workspace" aria-label="Selected license messaging"><div className="message-target-workspace-header"><div><p className="metric-label">Selected target</p><h2>{selectedTarget.alias || "Unnamed license"}</h2><p className="panel-note">{shortId(selectedTarget.id)} · active lease verified by the server before messaging reads and sends.</p></div><div className="message-target-workspace-actions"><a className="section-link" href={operatorContextHref("#/licenses", { licenseId: selectedTarget.id })}>Open full license workspace <ArrowRight size={14} aria-hidden="true" /></a><Button variant="ghost" size="sm" onClick={() => { setSelectedTarget(null); setAutoAssistTargetId(null); }}>Choose another</Button></div></div><LicenseMessaging licenseId={selectedTarget.id} page={selectedTarget.sourcePage ?? licenses?.pagination?.page ?? 1} licenseAlias={selectedTarget.alias} preparedAssist={selectedTarget.preparedRevision === historyContext.revision ? selectedTarget.preparedAssist : undefined} autoAssist={autoAssistTargetId === selectedTarget.id} {...historyContext} /></section>}

    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Account inbox remains separate from license messaging</strong><p>NodeHub can safely read and, when locally enabled, send against one active lease at a time. The account-wide conversation list and message-level mutations remain gated until their pagination, subject binding, and post-write contracts are verified.</p></div></div>
    <WorkspaceActions title="Messaging actions" description="Keep account communication connected to the surrounding operator workflow." actions={[{ label: "Open license inventory", href: "#/licenses", detail: "Search the returned page and choose a leased license to view its conversation." }, { label: "Review security state", href: "#/security", detail: "Inspect verification and account-level session signals." }, { label: "Review messaging preference", href: "#/settings", detail: "Keep preference review near the rest of the account settings." }]} />
  </div>;
}
