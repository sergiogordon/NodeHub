import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowLeft, ArrowUpRight, Clipboard, Download, ExternalLink, LoaderCircle, Search, X } from "lucide-react";
import type { LicensePendingRewards, LicenseRecord, PageInfo, StatisticsOverview } from "../lib/bff-client";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { licenseDisplayName, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { downloadCsv } from "../lib/csv";
import { operatorContextHref, useOperatorContext } from "../lib/operator-context";
import type { FleetScanResource } from "../lib/fleet-scan-resource";
import type { HistoryContext } from "./license-history";
import { LicenseHistory } from "./license-history";
import { FleetScanControl } from "./fleet-performance-scan";
import { DataTable } from "./data-table";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import {
  NODE_FILTERS,
  NODE_SORTS,
  type NodeFilter,
  type NodeRow,
  type NodeSort,
  filterNodeRows,
  sortNodeRows,
  summarizeNodeRows,
} from "../lib/nodes-analytics";
import { buildNodesHash, parseNodesViewState, type NodesViewState } from "../lib/nodes-view-state";

const EMPTY_SCAN: FleetScanResource = {
  resource: null,
  data: null,
  requested: false,
  refresh() {},
  cancel() {},
};

type NodesWorkspaceProps = {
  data?: StatisticsOverview | null;
  missing?: string[];
  loading?: boolean;
  error?: string | null;
  refreshError?: string | null;
  page?: number;
  pageInfo?: PageInfo;
  onPageChange?: (page: number) => void;
  scan?: FleetScanResource;
  pendingRewards?: LicensePendingRewards | null;
  pendingRewardsUnavailable?: boolean;
  historyContext?: HistoryContext;
};

type RowWithRecord = NodeRow & { record?: LicenseRecord | null };

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const safeMicros = (value: string | number | null | undefined) => value == null || value === "" ? null : value;

function stageLabel(row: NodeRow) {
  if (row.flagged === true) return "Flagged";
  if (typeof row.ups7dMicros === "number" && row.ups7dMicros > 0) return "Earning";
  if (row.leased === true) return "Leased";
  if (row.bound === true) return "Bound";
  if (row.leased === false && row.bound === false) return "Unassigned";
  return "Status unavailable";
}

function stageTone(stage: string): "success" | "warning" | "info" | "muted" {
  if (stage === "Flagged") return "warning";
  if (stage === "Leased") return "info";
  if (["Earning", "Bound"].includes(stage)) return "success";
  return "muted";
}

function relationshipLabel(row: NodeRow) {
  const facts = [row.bound === true ? "Bound" : row.bound === false ? "Not bound" : null, row.leased === true ? "Leased" : row.leased === false ? "Not leased" : null].filter(Boolean);
  return facts.length ? facts.join(" · ") : "Assignment not returned";
}

function displayName(row: NodeRow) {
  return licenseDisplayName(row.alias, row.licenseId);
}

function matchesLocalNodeQuery(row: RowWithRecord, query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  return [row.alias, row.licenseId, row.nodeId, row.record?.deviceName]
    .some(value => typeof value === "string" && value.toLocaleLowerCase().includes(normalized));
}

function pendingValue(pendingRewards: LicensePendingRewards | null | undefined, licenseId?: string) {
  if (!pendingRewards || !licenseId) return null;
  const value = pendingRewards.pendingByLicense[licenseId];
  if (value == null) return null;
  try {
    return BigInt(value) >= 0n ? value : null;
  } catch {
    return null;
  }
}

function directoryRecordToRow(record: LicenseRecord): RowWithRecord {
  return {
    licenseId: record.id,
    nodeId: record.nodeId ?? null,
    alias: record.alias ?? null,
    leased: record.isLeased ?? null,
    bound: record.isBound ?? null,
    flagged: record.flagged ?? null,
    uptime7d: record.uptime ?? null,
    ups24hMicros: null,
    ups7dMicros: null,
    ups30dMicros: null,
    upsAllMicros: null,
    record,
  };
}

function toNodeRow(row: StatisticsOverview["licensePerformance"][number]): RowWithRecord {
  return {
    licenseId: row.licenseId,
    nodeId: row.nodeId ?? null,
    alias: row.alias ?? null,
    leased: row.leased,
    bound: row.bound,
    flagged: row.flagged,
    uptime7d: row.uptime7d,
    ups24hMicros: row.ups24hMicros,
    ups7dMicros: row.ups7dMicros,
    ups30dMicros: row.ups30dMicros,
    upsAllMicros: row.upsAllMicros,
  };
}

function localPageInfo(page: number, pageSize: number, total: number): PageInfo {
  return {
    page,
    pageSize,
    returnedCount: Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize)),
    totalCount: total,
    nextPage: page * pageSize < total ? page + 1 : null,
    unavailable: false,
  };
}

function scopeCopy(mode: "current" | "search" | "complete", rows: number, total: number | null, scanAt?: string | null, query?: string) {
  if (mode === "complete") {
    const totalLabel = total?.toLocaleString() ?? rows.toLocaleString();
    return query ? `Full fleet search · ${rows.toLocaleString()} matches of ${totalLabel} licenses · received ${formatTimestampUtc(scanAt)} UTC` : `Full fleet · ${totalLabel} licenses · received ${formatTimestampUtc(scanAt)} UTC`;
  }
  if (mode === "search") return `Search index · ${total == null ? "count not reported by this read" : `${total.toLocaleString()} indexed matches`}`;
  return `Current page · ${rows.toLocaleString()} returned${total == null ? "" : ` of ${total.toLocaleString()}`}`;
}

function scopeObservedAt(mode: "current" | "search" | "complete", data: StatisticsOverview | null | undefined, directoryAt: string | null | undefined, scanAt: string | null | undefined) {
  if (mode === "complete") return scanAt ?? null;
  if (mode === "search") return directoryAt ?? null;
  return data?.fetchedAt ?? null;
}

function NodesDetail({ row, pendingRewards, pendingRewardsUnavailable, historyContext, onBack, opener, masked = false, outsideScope = false }: { row: RowWithRecord; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable: boolean; historyContext?: HistoryContext; onBack: () => void; opener: RefObject<HTMLButtonElement | null>; masked?: boolean; outsideScope?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const record = row.record;
  const licenseId = row.licenseId ?? "";
  const pending = pendingValue(pendingRewards, licenseId);
  const label = displayName(row);
  const stage = stageLabel(row);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    return () => { if (document.activeElement === heading.current) opener.current?.focus({ preventScroll: true }); };
  }, [opener]);
  const copyId = async () => {
    if (!navigator.clipboard?.writeText || !licenseId) return;
    try {
      await navigator.clipboard.writeText(licenseId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch { setCopied(false); }
  };
  return <aside className="nodes-detail-panel" aria-labelledby="nodes-detail-title">
    <div className="nodes-detail-topbar"><Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Back to fleet</Button><Button variant="ghost" size="icon" aria-label="Close license detail" onClick={onBack}><X size={17} aria-hidden="true" /></Button></div>
    <div className="nodes-detail-heading"><div className="min-w-0"><h2 id="nodes-detail-title" ref={heading} tabIndex={-1} className="nodes-detail-title">{label}</h2><p className="nodes-detail-id" title={licenseId}>{maskIdentifier(licenseId, masked, 8, 6)}</p></div><Badge variant={stageTone(stage)}>{stage}</Badge></div>
    <p className="nodes-detail-relationship">{relationshipLabel(row)}</p>
    {outsideScope && <p role="status" className="state-callout mt-3 p-3 text-xs">This license is focused from the route but is not in the currently loaded scope. Unreturned values stay unavailable.</p>}
    {/* One convention for a missing fact in this panel. A dash next to a
        sibling that reads "Not returned" makes the same gap look like two
        different things. */}
    <dl className="nodes-detail-facts">
      <div><dt>7D uptime</dt><dd>{row.uptime7d == null ? "Not returned" : formatUptime(row.uptime7d)}</dd></div>
      <div><dt>7D rewards</dt><dd>{row.ups7dMicros == null ? "Not returned" : formatRewardsUsd(safeMicros(row.ups7dMicros))}</dd></div>
      <div><dt>Pending rewards</dt><dd>{pendingRewards ? formatRewardsUsd(pending) : pendingRewardsUnavailable ? "Not returned" : "Loading"}</dd></div>
      <div><dt>24H rewards</dt><dd>{row.ups24hMicros == null ? "Not returned" : formatRewardsUsd(safeMicros(row.ups24hMicros))}</dd></div>
    </dl>
    <div className="nodes-detail-meta">
      <h3>Identifiers &amp; freshness</h3>
      <dl>
        <div><dt>Node ID</dt><dd>{record?.nodeId ?? row.nodeId ?? "Not returned"}</dd></div>
        <div><dt>Device</dt><dd>{record?.deviceName ?? "Not returned"}</dd></div>
        <div><dt>Last successful validation</dt><dd>{record?.validationLastSuccessAt ? formatTimestampUtc(record.validationLastSuccessAt) + " UTC" : "Not returned"}</dd></div>
        <div><dt>Lease end</dt><dd>{record?.leaseTo ? formatDate(record.leaseTo) : "Not returned"}</dd></div>
        <div><dt>Attestation</dt><dd>{record?.attestationTier ?? (record?.attested == null ? "Not returned" : record.attested ? "Attested" : "Not attested")}</dd></div>
      </dl>
    </div>
    <div className="nodes-detail-actions">
      {historyContext && <Button variant="outline" onClick={() => setHistoryOpen(value => !value)} aria-expanded={historyOpen}><ArrowUpRight size={14} aria-hidden="true" />{historyOpen ? "Hide reward & uptime history" : "Open reward & uptime history"}</Button>}
      <Button variant="ghost" size="sm" onClick={() => void copyId()} disabled={!licenseId || typeof navigator === "undefined" || !navigator.clipboard?.writeText}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}</Button>
      {row.leased === true && <a className="section-link" href={operatorContextHref("#/licenses", { licenseId })}>Review messaging &amp; lease <ExternalLink size={14} aria-hidden="true" /></a>}
    </div>
    {historyOpen && historyContext && <div className="nodes-detail-history"><LicenseHistory key={licenseId} licenseId={licenseId} initiallyOpened compact {...historyContext} /></div>}
  </aside>;
}

function NodeFilterChip({ filter, active, countValue, enabled, scope, onClick }: { filter: NodeFilter; active: boolean; countValue: number | null; enabled: boolean; scope: "current" | "search" | "complete"; onClick: () => void }) {
  const option = NODE_FILTERS.find(value => value.id === filter)!;
  const countText = countValue == null ? "—" : countValue.toLocaleString();
  // A bare dash next to a chip that does render a number reads as a real zero,
  // so the withheld count names the read that would supply it instead.
  const withheld = countValue == null ? `${option.label}: fleet-wide count needs a complete fleet scan` : null;
  return <button type="button" className={`nodes-exception-chip${active ? " is-active" : ""}`} aria-pressed={active} aria-label={withheld ?? `${option.label}: ${countText} ${scope} rows`} disabled={!enabled} title={!enabled ? "Run a complete fleet scan to enable this view" : withheld ?? `${option.label} · ${countText}`} onClick={onClick}><span className="nodes-chip-label">{option.label}</span><span className="nodes-chip-count">{countText}</span></button>;
}

export function NodesWorkspace({ data = null, missing = [], loading = false, error = null, refreshError = null, page = 1, pageInfo, onPageChange = () => {}, scan = EMPTY_SCAN, pendingRewards, pendingRewardsUnavailable = false, historyContext }: NodesWorkspaceProps) {
  const { context } = useOperatorContext();
  const { masked } = useLicenseIdsMasked(historyContext?.identity ?? "anonymous");
  const [urlState, setUrlState] = useState<NodesViewState>(() => parseNodesViewState());
  const [searchPage, setSearchPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(context.licenseId);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const complete = Boolean(scan.data);
  const searchActive = urlState.query.trim().length > 0;
  const directoryFilter = ["flagged", "bound", "leased"].includes(urlState.filter) ? urlState.filter as "flagged" | "bound" | "leased" : "all";
  const directoryEnabled = Boolean(historyContext?.identity && searchActive && !complete);
  const directory = useLicenseDirectorySearch({ query: urlState.query, page: searchPage, pageSize: 100, identity: historyContext?.identity, revision: historyContext?.revision, enabled: directoryEnabled, filters: { status: directoryFilter }, onUnauthorized: historyContext?.onUnauthorized });
  const directoryBuilding = directory?.data?.coverage.state === "building";
  const directoryPending = directoryEnabled && (!directory || directory.loading || directoryBuilding);
  const searchUnavailable = directoryEnabled && Boolean(directory?.error && !directory.data);
  const scanRows = useMemo<RowWithRecord[]>(() => (scan.data?.rows ?? []).map(toNodeRow), [scan.data?.rows]);
  const currentRows = useMemo<RowWithRecord[]>(() => (data?.licensePerformance ?? []).map(toNodeRow), [data?.licensePerformance]);
  const directoryRows = useMemo<RowWithRecord[]>(() => (directory?.data?.licenses ?? []).map(directoryRecordToRow), [directory?.data?.licenses]);
  const performanceRows = complete ? scanRows : currentRows;
  const performanceByLicense = useMemo(() => new Map(performanceRows.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performanceRows]);
  const searchRows = useMemo<RowWithRecord[]>(() => directoryRows.map(row => performanceByLicense.get(row.licenseId ?? "") ? { ...row, ...performanceByLicense.get(row.licenseId ?? "")!, record: row.record } : row), [directoryRows, performanceByLicense]);
  const searchReady = searchActive && !complete && !directoryPending && !searchUnavailable && Boolean(directory?.data);
  const mode: "current" | "search" | "complete" = complete ? "complete" : searchReady ? "search" : "current";
  // Keep the current returned rows in place while the account-wide search is
  // building or unavailable. The scope line names that hand-off so an operator
  // never mistakes a transient empty search response for an empty fleet.
  const sourceRows = mode === "complete" ? scanRows : mode === "search" && !directoryPending && !searchUnavailable ? searchRows : currentRows;
  const queryRows = useMemo(() => mode === "complete" && searchActive ? sourceRows.filter(row => matchesLocalNodeQuery(row, urlState.query)) : sourceRows, [mode, searchActive, sourceRows, urlState.query]);
  const summary = useMemo(() => summarizeNodeRows(sourceRows, { complete: mode === "complete" }), [mode, sourceRows]);
  const filteredRows = useMemo(() => filterNodeRows(queryRows, urlState.filter, { complete: mode === "complete" }), [mode, queryRows, urlState.filter]);
  const sortedRows = useMemo(() => sortNodeRows(filteredRows, urlState.sort, { complete: mode === "complete" }), [filteredRows, mode, urlState.sort]);
  const pageSize = mode === "search" ? 100 : mode === "complete" ? 25 : pageInfo?.pageSize ?? 25;
  const localTotal = sortedRows.length;
  const pageRows = mode === "search" ? sortedRows : mode === "complete" ? sortedRows.slice((page - 1) * pageSize, page * pageSize) : sortedRows;
  const effectivePageInfo = mode === "search" ? directory?.data?.pagination : mode === "complete" ? localPageInfo(page, pageSize, localTotal) : pageInfo;
  const selectedRow = sourceRows.find(row => row.licenseId === selectedId) ?? null;
  const metadataById = useMemo(() => new Map(searchRows.filter(row => row.record).map(row => [row.licenseId!, row.record!])), [searchRows]);
  const selectedWithMetadata = selectedRow
    ? { ...selectedRow, record: selectedRow.record ?? metadataById.get(selectedRow.licenseId ?? "") ?? null }
    : selectedId ? { licenseId: selectedId, record: metadataById.get(selectedId) ?? null } : null;
  const completeViewKey = `${mode}:${urlState.query}:${urlState.filter}`;
  const previousCompleteViewKey = useRef(completeViewKey);
  const observedAt = scopeObservedAt(mode, data, directory?.data?.fetchedAt, scan.data?.fetchedAt);
  const totalScope = mode === "complete" ? scan.data?.totalLicenses ?? sourceRows.length : mode === "search" ? directory?.data?.pagination.totalCount ?? null : pageInfo?.totalCount ?? null;
  const scope = scopeCopy(mode, mode === "complete" && searchActive ? queryRows.length : sourceRows.length, totalScope, scan.data?.fetchedAt, mode === "complete" && searchActive ? urlState.query : undefined);
  const updateUrl = (patch: Partial<NodesViewState>) => {
    const next = { ...urlState, ...patch };
    setUrlState(next);
    if (typeof window !== "undefined") window.location.hash = buildNodesHash(next, context);
  };
  useEffect(() => {
    const sync = () => setUrlState(parseNodesViewState());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => { if (context.licenseId !== selectedId) setSelectedId(context.licenseId); }, [context.licenseId, selectedId]);
  useEffect(() => { setSearchPage(1); }, [urlState.query, urlState.filter]);
  useEffect(() => {
    const changed = previousCompleteViewKey.current !== completeViewKey;
    previousCompleteViewKey.current = completeViewKey;
    if (changed && mode === "complete" && page !== 1) onPageChange(1);
  }, [completeViewKey, mode, onPageChange, page]);
  const openDetail = (row: RowWithRecord, target?: HTMLButtonElement) => {
    if (!row.licenseId) return;
    openerRef.current = target ?? null;
    setSelectedId(row.licenseId);
    if (typeof window !== "undefined") window.location.hash = buildNodesHash(urlState, { ...context, licenseId: row.licenseId });
  };
  const closeDetail = () => {
    setSelectedId(null);
    if (typeof window !== "undefined") window.location.hash = buildNodesHash(urlState, { ...context, licenseId: null });
    window.requestAnimationFrame(() => openerRef.current?.focus({ preventScroll: true }));
  };
  const exportRows = () => {
    if (!pageRows.length) return;
    const exportScope = mode === "complete" ? (searchActive ? "full-fleet-search" : "full-fleet") : mode === "search" ? "search-results" : "current-page";
    const observed = observedAt ?? "not-reported";
    const date = observed === "not-reported" ? "unknown" : observed.slice(0, 10);
    const rows = mode === "complete" ? sortedRows : pageRows;
    downloadCsv(`nodehub-nodes-${exportScope}-${date}.csv`, ["coverage_scope", "observed_at_utc", "alias", "license_id", "node_id", "status", "bound", "leased", "flagged", "uptime_7d", "rewards_7d", "pending_rewards"], rows.map(row => [scope, observed, row.alias ?? "", row.licenseId ?? "", row.nodeId ?? "", stageLabel(row), row.bound, row.leased, row.flagged, row.uptime7d ?? "", row.ups7dMicros ?? "", pendingValue(pendingRewards, row.licenseId ?? undefined)]));
  };
  const renderRows = pageRows.map((row, index) => {
    const rowWithRecord = row as RowWithRecord;
    const label = displayName(rowWithRecord);
    const pending = pendingValue(pendingRewards, rowWithRecord.licenseId ?? undefined);
    const validation = rowWithRecord.record?.validationLastSuccessAt;
    return [
      <div className="nodes-license-cell"><button ref={element => { if (rowWithRecord.licenseId === selectedId) openerRef.current = element; }} type="button" className="nodes-license-trigger" aria-label={`Inspect ${label}`} aria-pressed={rowWithRecord.licenseId === selectedId} onClick={event => openDetail(rowWithRecord, event.currentTarget)}><span className="nodes-license-name">{label}</span><span className="nodes-license-id">{maskIdentifier(rowWithRecord.licenseId ?? undefined, masked, 8, 6)}</span></button><span className="nodes-license-secondary">{rowWithRecord.nodeId ? `Node ${maskIdentifier(rowWithRecord.nodeId, masked, 7, 5)}` : "Node ID not returned"}</span></div>,
      <div className="nodes-status-cell"><Badge variant={stageTone(stageLabel(rowWithRecord))}>{stageLabel(rowWithRecord)}</Badge><span>{relationshipLabel(rowWithRecord)}</span></div>,
      // The detail panel and the Pending cell in this same row both spell out
      // "Not returned". A bare dash in a numeric column would widen it, so the
      // reason rides on the title and accessible name instead.
      <span className={rowWithRecord.uptime7d == null ? "nodes-unavailable" : undefined} title={rowWithRecord.uptime7d == null ? "7D uptime not returned by this read" : undefined} aria-label={rowWithRecord.uptime7d == null ? "7D uptime not returned by this read" : undefined}>{formatUptime(rowWithRecord.uptime7d)}</span>,
      <span className={rowWithRecord.ups7dMicros == null ? "nodes-unavailable" : undefined} title={rowWithRecord.ups7dMicros == null ? "7D rewards not returned by this read" : undefined} aria-label={rowWithRecord.ups7dMicros == null ? "7D rewards not returned by this read" : undefined}>{formatRewardsUsd(safeMicros(rowWithRecord.ups7dMicros))}</span>,
      <span className={pendingRewards ? undefined : "nodes-unavailable"}>{pendingRewards ? formatRewardsUsd(pending) : pendingRewardsUnavailable ? "Not returned" : "Loading"}</span>,
      <span className={validation ? "nodes-validation" : "nodes-unavailable"} title={validation ? `${formatTimestampUtc(validation)} UTC` : undefined}>{validation ? `${formatTimestampUtc(validation)} UTC` : "Not returned"}</span>,
    ];
  });
  const hasCurrentContent = Boolean(data || scan.data || directory?.data);
  const performanceUnavailable = missing.includes("statistics.license-performance");
  if (loading && !hasCurrentContent) return <p role="status" className="loading-line flex items-center gap-3 text-sm"><LoaderCircle className="animate-spin" size={16} aria-hidden="true" />Loading fleet performance…</p>;
  if (error && !hasCurrentContent) return <Card role="alert" className="state-callout"><CardContent className="p-6 text-sm"><p>{error}</p></CardContent></Card>;
  return <div className="nodes-workspace space-y-5">
    {(refreshError || (missing.length > 0 && hasCurrentContent)) && <div role="status" className="state-callout p-3 text-sm">{refreshError ?? "Some fleet sources are unavailable. Returned rows remain visible and unknown values stay blank."}</div>}
    {(data?.licensePerformanceGroupsError || scan.data?.metadataCoverage?.groups === "partial") && <div role="status" className="state-callout p-3 text-sm">Group labels were not returned for some performance rows. Core fleet metrics remain available; group membership stays unreported.</div>}
    {performanceUnavailable && !hasCurrentContent && <div role="alert" className="state-callout p-3 text-sm">Fleet performance is unavailable for this read. Retry the current account read; no empty-fleet conclusion is claimed.</div>}
    <section className="nodes-operations-header" aria-labelledby="nodes-operations-title"><div><h2 id="nodes-operations-title">Operate the fleet</h2><p className="panel-note mt-1">Find exceptions quickly, then inspect one license without losing the fleet context.</p></div><div className="nodes-coverage-actions"><span className="nodes-coverage-pill" title={observedAt ? `Received ${formatTimestampUtc(observedAt)} UTC` : undefined}>{scope}</span><FleetScanControl analysis={scan} compact /></div></section>
    <dl className="nodes-scope-summary" aria-label="Fleet scope summary"><div><dt>Licenses in scope</dt><dd>{count(mode === "complete" ? scan.data?.totalLicenses : mode === "search" ? directory?.data?.pagination.totalCount ?? null : pageInfo?.totalCount ?? sourceRows.length)}</dd></div><div><dt>Earning</dt><dd>{summary.earning == null ? "—" : summary.earning.toLocaleString()}</dd></div><div><dt>Flagged</dt><dd>{summary.flagged == null ? "—" : summary.flagged.toLocaleString()}</dd></div><div><dt>0% uptime</dt><dd>{summary.zeroUptime == null ? "—" : summary.zeroUptime.toLocaleString()}</dd></div></dl>
    <section className="nodes-exception-strip" aria-label="Fleet exception filters"><div className="nodes-exception-strip-heading"><h2>Review shortcuts</h2><span className="panel-note">{mode === "complete" ? "Complete-scan counts" : mode === "current" ? "Current returned rows" : "Counts follow the loaded search result"}</span></div><div className="nodes-exception-chips">{NODE_FILTERS.map(filter => <NodeFilterChip key={filter.id} filter={filter.id} active={urlState.filter === filter.id} countValue={summary.counts[filter.id] ?? null} enabled={filter.id === "needs-review" || mode !== "search" || ["flagged", "bound", "leased", "unassigned"].includes(filter.id)} scope={mode} onClick={() => updateUrl({ filter: filter.id })} />)}</div></section>
    <div className={`nodes-layout${selectedWithMetadata ? " has-detail" : ""}`}>
      <Card className="table-panel nodes-table-panel"><CardHeader className="gap-3"><div className="nodes-table-heading"><div><CardTitle>Fleet table</CardTitle><p className="panel-note mt-1">{scope}. Status and reward values come from the returned source; missing values are not inferred.</p></div><Button variant="outline" size="sm" disabled={!pageRows.length || (mode !== "complete" && !effectivePageInfo)} onClick={exportRows}><Download size={14} aria-hidden="true" />Export {mode === "complete" ? searchActive ? "matching scan rows" : "full fleet" : mode === "search" ? "search results" : "current page"}</Button></div><div className="nodes-controls"><label className="nodes-search-field"><span>Search alias, license ID, node, or device</span><div><Search size={16} aria-hidden="true" /><input name="nodes-search" aria-label="Search alias, license ID, node, or device" type="search" maxLength={120} autoComplete="off" placeholder="Alias, license ID, node, or device" value={urlState.query} onChange={event => updateUrl({ query: event.target.value })} onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Escape" && urlState.query) { event.preventDefault(); updateUrl({ query: "" }); } if (event.key === "Enter" && !event.nativeEvent.isComposing && !directoryPending && pageRows.length === 1 && (mode !== "search" || effectivePageInfo?.totalCount === 1)) { event.preventDefault(); openDetail(pageRows[0]); } }} /></div></label>{urlState.query && <Button variant="ghost" size="icon" aria-label="Clear Nodes search" onClick={() => updateUrl({ query: "" })}><X size={15} aria-hidden="true" /></Button>}<label className="nodes-select-field"><span>Sort</span><select aria-label="Sort Nodes records" value={urlState.sort} onChange={event => updateUrl({ sort: event.target.value as NodeSort })}>{NODE_SORTS.map(sort => <option key={sort.id} value={sort.id}>{sort.label}{mode === "current" ? " · returned" : ""}</option>)}</select></label></div></CardHeader><CardContent>{directoryPending && <p role="status" className="loading-line mb-3">{directoryBuilding ? `Indexing ${directory?.data?.coverage.indexedCount ?? 0} of ${directory?.data?.coverage.providerTotal?.toLocaleString() ?? "—"} licenses… current rows remain visible.` : "Searching the account-wide license index… current rows remain visible."}</p>}{directory?.error && !directory.data && <p role="alert" className="state-callout mb-3 p-3 text-sm">The search index is unavailable. Clear the query to browse the current returned rows.</p>}<p className="nodes-table-meta" role="status" aria-live="polite">{directoryPending ? "Search is still building." : `${pageRows.length.toLocaleString()} rows shown · ${scope}`}</p><DataTable label="Nodes fleet operations" headers={["License / alias", "Status", "Uptime", "7D rewards", "Pending", "Last validation"]} rows={renderRows} empty={directoryPending ? "Current rows remain visible while the search index builds." : searchUnavailable ? "Search is unavailable. Clear the query to browse the current returned page." : mode === "search" ? "No indexed licenses match these filters." : mode === "complete" && searchActive ? "No scanned licenses match these filters." : performanceUnavailable ? "Fleet performance is unavailable for this read. Retry; no empty-fleet conclusion is claimed." : sourceRows.length ? "No returned rows match these filters." : "No fleet performance rows returned."} />{effectivePageInfo && <nav aria-label="Nodes fleet pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]"><span aria-live="polite">Page {effectivePageInfo.page} · {effectivePageInfo.returnedCount ?? pageRows.length} returned{effectivePageInfo.totalCount != null ? ` · ${effectivePageInfo.totalCount.toLocaleString()} total` : ""}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={effectivePageInfo.page <= 1 || loading || directoryPending} onClick={() => mode === "search" ? setSearchPage(value => value - 1) : onPageChange(Math.max(1, effectivePageInfo.page - 1))}>Previous</Button><Button variant="outline" size="sm" disabled={!effectivePageInfo.nextPage || loading || directoryPending} onClick={() => mode === "search" ? setSearchPage(effectivePageInfo.nextPage!) : onPageChange(effectivePageInfo.nextPage!)}>Next</Button></div></nav>}</CardContent></Card>
      {selectedWithMetadata && <NodesDetail row={selectedWithMetadata} outsideScope={!selectedRow} masked={masked} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} historyContext={historyContext} onBack={closeDetail} opener={openerRef} />}
    </div>
  </div>;
}
