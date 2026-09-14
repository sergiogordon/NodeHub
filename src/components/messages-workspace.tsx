import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, LoaderCircle, LockKeyhole, MessageSquare, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { getMessageAssistBatch, type AccountStatus, type LicensesOverview, type MessageAssistBatch, type MessageAssistItem } from "../lib/bff-client";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { operatorContextHref } from "../lib/operator-context";
import { startResourceRead, type Resource } from "../lib/resource-state";
import type { HistoryContext } from "./license-history";
import { LicenseMessaging } from "./license-messaging";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type License = NonNullable<LicensesOverview["licenses"]>[number] & { preparedAssist?: MessageAssistItem; preparedRevision?: number };

export type MessageSearchState = "base-loading" | "search-loading" | "search-unavailable" | "base-unavailable" | "results" | "empty";

export function resolveMessageSearchState({ active, directoryEnabled, pending, unavailable, hasData, baseLoading, baseAvailable, matchCount }: {
  active: boolean;
  directoryEnabled: boolean;
  pending: boolean;
  unavailable: boolean;
  hasData: boolean;
  baseLoading: boolean;
  baseAvailable: boolean;
  matchCount: number;
}): MessageSearchState {
  if (!active) {
    if (baseLoading) return "base-loading";
    if (!baseAvailable) return "base-unavailable";
    return matchCount > 0 ? "results" : "empty";
  }
  if (!directoryEnabled || unavailable) return "search-unavailable";
  if (pending || !hasData) return "search-loading";
  return matchCount > 0 ? "results" : "empty";
}

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;

function draftStateLabel(state: MessageAssistItem["state"]) {
  return { ready: "Draft ready", hold: "Review", unavailable: "Unavailable", no_action: "No action" }[state];
}

function draftStateVariant(state: MessageAssistItem["state"]) {
  return state === "ready" ? "success" as const : state === "hold" ? "warning" as const : "muted" as const;
}

function TargetList({ data, missing, loading, selectedId, onSelect, onSearchActiveChange, pagination, historyContext, drafts, draftsLoading, draftsError, onPrepareDrafts, onRetryDrafts, canPrepareDrafts }: {
  data?: LicensesOverview | null;
  missing: string[];
  loading: boolean;
  selectedId: string | null;
  onSelect: (license: License, autoAssist?: boolean) => void;
  onSearchActiveChange: (active: boolean) => void;
  pagination?: ReactNode;
  historyContext?: HistoryContext;
  drafts: Map<string, MessageAssistItem>;
  draftsLoading: boolean;
  draftsError: string | null;
  onPrepareDrafts: () => void;
  onRetryDrafts: () => void;
  canPrepareDrafts: boolean;
}) {
  const [query, setQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [leasedOnly, setLeasedOnly] = useState(true);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const directoryEnabled = Boolean(historyContext?.identity);
  const search = useLicenseDirectorySearch({ query, page: searchPage, leasedOnly, identity: historyContext?.identity, revision: historyContext?.revision, enabled: Boolean(directoryEnabled && query.trim()), onUnauthorized: historyContext?.onUnauthorized });
  const searchActive = normalizedQuery.length > 0;
  const searchPending = searchActive && directoryEnabled && (!search || search.loading);
  const searchUnavailable = searchActive && (!directoryEnabled || Boolean(search?.error));
  const inventory = searchActive ? (search?.data?.licenses ?? []) : data?.licenses ?? [];
  const matches = useMemo(() => inventory.filter(license => {
    if (!searchActive && leasedOnly && license.isLeased !== true) return false;
    if (!normalizedQuery) return true;
    return [license.alias, license.id, license.nodeId, license.deviceName].some(value => value?.toLocaleLowerCase().includes(normalizedQuery));
  }), [inventory, leasedOnly, normalizedQuery, searchActive]);
  useEffect(() => { setSearchPage(1); }, [leasedOnly, normalizedQuery]);
  const visibleMatches = searchActive ? matches : matches.slice(0, 12);
  const searchTotal = search?.data?.pagination.totalCount;
  const prepareAllowed = canPrepareDrafts && !searchActive;
  const searchState = resolveMessageSearchState({ active: searchActive, directoryEnabled, pending: searchPending, unavailable: searchUnavailable, hasData: Boolean(search?.data), baseLoading: loading, baseAvailable: !missing.includes("licenses.list") && Boolean(data), matchCount: matches.length });

  return <div className="messages-list-pane">
    <div className="messages-list-header">
      <label className="message-search-field"><span className="sr-only">Search all licenses by alias, ID, node, or device</span><Input name="license-search" autoComplete="off" aria-label="Search all licenses by alias, ID, node, or device" type="search" placeholder="Search by alias or last 4" value={query} onChange={event => { const value = event.target.value; setQuery(value); setSearchPage(1); onSearchActiveChange(value.trim().length > 0); }} /><Search size={15} aria-hidden="true" />{query && <button type="button" className="message-search-clear" aria-label="Clear search" onClick={() => { setQuery(""); setSearchPage(1); onSearchActiveChange(false); }}><X size={13} aria-hidden="true" /></button>}</label>
      <div className="messages-list-toolbar">
        <div className="messages-segmented" role="group" aria-label="Filter licenses">
          <Button size="sm" variant={leasedOnly ? "secondary" : "ghost"} aria-pressed={leasedOnly} onClick={() => setLeasedOnly(true)}>Leased</Button>
          <Button size="sm" variant={!leasedOnly ? "secondary" : "ghost"} aria-pressed={!leasedOnly} onClick={() => setLeasedOnly(false)}>All</Button>
        </div>
        <Button size="sm" variant="ghost" disabled={!prepareAllowed || draftsLoading} onClick={onPrepareDrafts} title={searchActive ? "Clear search to prepare drafts for the returned license page" : "Prepare source-backed drafts for up to 12 leased licenses on this page"}><Sparkles size={13} aria-hidden="true" />{draftsLoading ? "Preparing…" : "Prepare drafts"}</Button>
      </div>
    </div>
    <p className="messages-list-count" aria-live="polite">{searchState === "base-loading" ? "Loading inventory…" : searchState === "search-loading" ? "Building the account search index…" : searchState === "search-unavailable" ? "Search is temporarily unavailable" : searchState === "base-unavailable" ? "License inventory unavailable" : searchActive ? `${searchTotal == null ? "—" : searchTotal.toLocaleString()} match${searchTotal === 1 ? "" : "es"} across the account` : `${matches.length.toLocaleString()} on this page`}</p>
    {draftsError && !searchActive && <div className="messages-list-assist-error" role="alert"><span>{draftsError}</span><Button size="sm" variant="outline" onClick={onRetryDrafts} disabled={draftsLoading}><RefreshCw size={13} aria-hidden="true" />Retry drafts</Button></div>}
    <div className="messages-list-body" aria-busy={searchPending}>
      {searchState === "base-loading" ? <div className="messages-list-empty" role="status"><span>Loading the returned license page…</span></div>
        : searchState === "search-loading" ? <div className="messages-list-empty" role="status"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" /><span>Building the complete account inventory index…</span></div>
        : searchState === "search-unavailable" ? <div className="messages-list-empty" role="alert"><LockKeyhole size={16} aria-hidden="true" /><span>{directoryEnabled ? "Complete search is temporarily unavailable. Clear the query to browse the loaded page, or retry the account read." : "Sign in to search the complete account inventory."}</span></div>
        : searchState === "base-unavailable" ? <div className="messages-list-empty" role="status"><LockKeyhole size={16} aria-hidden="true" /><span>License inventory is unavailable.</span></div>
        : searchState === "results" ? <ul className="messages-list" aria-label={searchActive ? "Complete inventory license targets" : "Returned license targets"}>{visibleMatches.map(license => {
          const draft = drafts.get(license.id);
          return <li key={license.id}><button type="button" className={`messages-row ${selectedId === license.id ? "is-selected" : ""}`} aria-current={selectedId === license.id} onClick={() => onSelect(license)}>
            <span className="messages-row-copy"><strong>{license.alias || "Unnamed license"}</strong><span>{shortId(license.id)}{license.deviceName ? ` · ${license.deviceName}` : ""}</span></span>
            <span className="messages-row-facts">
              {draft && <Badge variant={draftStateVariant(draft.state)}>{draftStateLabel(draft.state)}</Badge>}
              <span className={`messages-row-lease ${license.isLeased === true ? "is-leased" : ""}`}>{license.isLeased === true ? `Leased · ${formatDate(license.leaseTo)}` : "Not leased"}</span>
              <ChevronRight size={15} aria-hidden="true" />
            </span>
          </button></li>;
        })}</ul>
        : <div className="messages-list-empty" role="status"><MessageSquare size={16} aria-hidden="true" /><span>{searchActive ? `No indexed matches for “${query.trim()}”.` : inventory.length ? "No returned matches on this page." : "No licenses were returned for this account."}</span></div>}
      {!searchActive && matches.length > 12 && <p className="messages-list-note">Showing the first 12 on this page. Search to query the complete account.</p>}
      {searchActive ? <LicenseDirectoryPagination label="Messaging license search" info={search?.data?.pagination} loading={Boolean(search?.loading)} onChange={setSearchPage} /> : pagination}
    </div>
    <p className="messages-list-boundary">Search uses a server-side, account-scoped index. The first query may build it from provider pages; later queries reuse the warmed index. Draft preparation stays on the returned page; it does not scan thousands of licenses or meter usage for hidden search results.</p>
  </div>;
}

function DetailPane({ selected, historyContext, licensesPage, onClose }: { selected: License; historyContext: HistoryContext; licensesPage: number; onClose: () => void }) {
  return <div className="messages-detail-pane">
    <div className="messages-detail-header">
      <Button variant="ghost" size="icon" className="messages-detail-back" aria-label="Back to license list" onClick={onClose}><ArrowLeft size={16} aria-hidden="true" /></Button>
      <div className="min-w-0">
        <h2>{selected.alias || "Unnamed license"}</h2>
        <p>{shortId(selected.id)} · active lease verified by the server before reads and sends</p>
      </div>
      <a className="section-link messages-detail-link" href={operatorContextHref("#/licenses", { licenseId: selected.id })}>Open license</a>
    </div>
    <div className="messages-detail-body">
      <LicenseMessaging licenseId={selected.id} page={selected.sourcePage ?? licensesPage} licenseAlias={selected.alias} preparedAssist={selected.preparedRevision === historyContext.revision ? selected.preparedAssist : undefined} embedded {...historyContext} />
    </div>
  </div>;
}

function useDraftBatch({ page, canPrepare, identity, revision, onUnauthorized }: { page: number; canPrepare: boolean; identity: string; revision: number; onUnauthorized: () => void }) {
  const [requested, setRequested] = useState(false);
  const [retry, setRetry] = useState(0);
  const [resource, setResource] = useState<Resource<MessageAssistBatch> | null>(null);
  const key = [identity, page, revision, retry].join(":");
  useEffect(() => {
    if (!requested) return;
    return startResourceRead(key, signal => getMessageAssistBatch(page, 12, undefined, signal), setResource, onUnauthorized);
  }, [key, onUnauthorized, page, requested]);
  useEffect(() => { setRequested(false); setRetry(0); setResource(null); }, [identity, revision, page]);
  const prepare = () => { if (!canPrepare) return; setRequested(true); setRetry(value => value + 1); setResource(null); };
  const current = resource?.identity === key ? resource : null;
  const drafts = useMemo(() => new Map((current?.data?.items ?? []).map(item => [item.licenseId, item])), [current]);
  return { drafts, loading: Boolean(requested && (!current || current.loading)), error: current?.error ?? null, prepare };
}

export function MessagesWorkspace({ data, missing, licenses, licensesMissing = [], licensesLoading = false, targetPagination, historyContext }: { data: AccountStatus; missing: string[]; licenses?: LicensesOverview | null; licensesMissing?: string[]; licensesLoading?: boolean; targetPagination?: ReactNode; historyContext?: HistoryContext }) {
  const messaging = data.messaging;
  const unavailable = missing.includes("messaging.conversations") || !messaging;
  const preference = data.optedIn == null ? "—" : data.optedIn ? "Enabled" : "Not enabled";
  const [selectedTarget, setSelectedTarget] = useState<License | null>(null);
  const [searchActive, setSearchActive] = useState(false);
  useEffect(() => {
    const current = selectedTarget && licenses?.licenses?.find(license => license.id === selectedTarget.id);
    if (selectedTarget && selectedTarget.isLeased !== true && current?.isLeased !== true) setSelectedTarget(null);
  }, [licenses, selectedTarget]);
  const selectTarget = (license: License) => setSelectedTarget({ ...license, preparedRevision: historyContext?.revision });
  const licensesPage = licenses?.pagination?.page ?? 1;
  const leasedOnPage = (licenses?.licenses ?? []).filter(license => license.isLeased === true).length;
  const canPrepareDrafts = !searchActive && !licensesLoading && !licensesMissing.includes("licenses.list") && leasedOnPage > 0;
  const batch = useDraftBatch({ page: licensesPage, canPrepare: canPrepareDrafts, identity: historyContext?.identity ?? "signed-out", revision: historyContext?.revision ?? 0, onUnauthorized: historyContext?.onUnauthorized ?? (() => {}) });
  const handleSearchActiveChange = (active: boolean) => {
    setSearchActive(active);
    if (active) setSelectedTarget(null);
  };

  return <div className="space-y-5">
    <MetricStrip label="Messaging summary" items={[
      { label: "Conversations", value: unavailable ? "—" : count(messaging?.conversationCount) },
      { label: "Unread", value: unavailable ? "—" : count(messaging?.unreadCount) },
      { label: "Last activity", value: unavailable ? "—" : formatTimestampUtc(messaging?.lastMessageAt) },
      { label: "Messaging preference", value: preference },
    ]} />

    {unavailable && <p className="messages-inline-note" role="status"><LockKeyhole size={14} aria-hidden="true" />The provider did not return conversation summaries for this account, so account-wide counts stay blank. Individual conversations below are still verified per lease.</p>}

    <Card className="messages-split-card">
      <div className={`messages-split ${selectedTarget ? "has-selection" : ""}`}>
        <TargetList data={licenses} missing={licensesMissing} loading={licensesLoading} selectedId={selectedTarget?.id ?? null} onSelect={selectTarget} onSearchActiveChange={handleSearchActiveChange} pagination={targetPagination} historyContext={historyContext} drafts={batch.drafts} draftsLoading={batch.loading} draftsError={batch.error} onPrepareDrafts={batch.prepare} onRetryDrafts={batch.prepare} canPrepareDrafts={canPrepareDrafts} />
        {selectedTarget && historyContext ? <DetailPane selected={selectedTarget} historyContext={historyContext} licensesPage={licensesPage} onClose={() => setSelectedTarget(null)} /> : <div className="messages-detail-pane messages-detail-empty"><MessageSquare size={28} aria-hidden="true" /><p>Select a license to view its conversation</p></div>}
      </div>
    </Card>

    <p className="messages-footnote">NodeHub reads and sends against one verified, active lease at a time. Draft preparation stays bounded to the licenses on this page and does not scan thousands of licenses; the account-wide inbox and message-level mutations stay disabled until their pagination and post-write contracts are verified. Nothing here is ever fabricated or sent automatically.</p>

    <WorkspaceActions title="Messaging actions" description="Keep account communication connected to the surrounding operator workflow." actions={[{ label: "Open license inventory", href: "#/licenses", detail: "Search the complete inventory and choose a leased license to view its conversation." }, { label: "Review security state", href: "#/security", detail: "Inspect verification and account-level session signals." }, { label: "Review messaging preference", href: "#/settings", detail: "Keep preference review near the rest of the account settings." }]} />
  </div>;
}
