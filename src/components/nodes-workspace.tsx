import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowLeft, ArrowUpRight, Download, Search, X } from "lucide-react";
import { downloadCsv } from "../lib/csv";
import { licenseDisplayName, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { createLicenseRouteRef, resolveLicenseRouteRef } from "../lib/navigation";
import { summarizeNodeRewards, type NodeRewardGroup } from "../lib/node-rewards";
import { operatorContextHref, useOperatorContext } from "../lib/operator-context";
import type { FleetScanResource } from "../lib/fleet-scan-resource";
import { isCompleteFleetScan } from "../lib/fleet-scan-resource";
import type { HistoryContext } from "./license-history";
import { FleetScanControl } from "./fleet-performance-scan";
import { DataTable } from "./data-table";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { buildNodesHash, normalizeNodesQuery, parseNodesViewState } from "../lib/nodes-view-state";

const EMPTY_SCAN: FleetScanResource = {
  resource: null,
  data: null,
  requested: false,
  refresh() {},
  cancel() {},
};

const NODE_PAGE_SIZE = 25;

type NodeSort = "rewards-desc" | "earning-desc" | "licenses-desc";

const NODE_SORTS: Array<{ id: NodeSort; label: string }> = [
  { id: "rewards-desc", label: "Highest 7D rewards" },
  { id: "earning-desc", label: "Most earning licenses" },
  { id: "licenses-desc", label: "Most licenses" },
];

type NodesWorkspaceProps = {
  scan?: FleetScanResource;
  historyContext?: HistoryContext;
};

function compareRewards(left: bigint | null, right: bigint | null) {
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
  return left === right ? 0 : left > right ? -1 : 1;
}

function matchesNodeSearch(node: NodeRewardGroup, query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  return node.nodeId.toLocaleLowerCase().includes(normalized)
    || node.licenses.some(license => license.licenseId.toLocaleLowerCase().includes(normalized)
      || license.alias?.toLocaleLowerCase().includes(normalized));
}

function NodeRewardsDetail({ node, identity, masked, onClose, opener }: {
  node: NodeRewardGroup;
  identity: string;
  masked: boolean;
  onClose: () => void;
  opener: RefObject<HTMLButtonElement | null>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const earningLicenses = node.licenses.filter(license => license.rewards7dMicros !== null && license.rewards7dMicros > 0);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === heading.current) opener.current?.focus({ preventScroll: true });
    };
  }, [node.nodeId, opener]);

  return <aside className="nodes-detail-panel" aria-labelledby="nodes-detail-title">
    <div className="nodes-detail-topbar">
      <Button variant="ghost" size="sm" onClick={onClose}><ArrowLeft size={15} aria-hidden="true" />Back to nodes</Button>
      <Button variant="ghost" size="icon" aria-label="Close node rewards" onClick={onClose}><X size={17} aria-hidden="true" /></Button>
    </div>
    <div className="nodes-detail-heading">
      <div className="min-w-0">
        <h2 id="nodes-detail-title" ref={heading} tabIndex={-1} className="nodes-detail-title">Node {maskIdentifier(node.nodeId, masked, 9, 6)}</h2>
        <p className="nodes-detail-id" title={masked ? maskIdentifier(node.nodeId, true, 9, 6) : node.nodeId}>{maskIdentifier(node.nodeId, masked, 9, 6)}</p>
      </div>
    </div>
    <p className="nodes-detail-relationship">7D rewards below are summed from earning licenses assigned to this node.</p>
    <dl className="nodes-detail-facts">
      <div><dt>Licenses on node</dt><dd>{node.licenseCount.toLocaleString()}</dd></div>
      <div><dt>Earning licenses</dt><dd>{node.earningLicenseCount == null ? "Not returned" : node.earningLicenseCount.toLocaleString()}</dd></div>
      <div><dt>Total 7D rewards</dt><dd>{formatRewardsUsd(node.rewards7dMicros)}</dd></div>
    </dl>
    <section className="nodes-earning-list" aria-labelledby="nodes-earning-title">
      <div className="nodes-earning-heading"><h3 id="nodes-earning-title">Earning licenses</h3><span>{earningLicenses.length.toLocaleString()}</span></div>
      {node.unreportedRewardCount > 0 && <p className="nodes-unassigned-note">Rewards were not returned for {node.unreportedRewardCount.toLocaleString()} license{node.unreportedRewardCount === 1 ? "" : "s"}; node totals are withheld.</p>}
      {earningLicenses.length > 0 ? <ul className="nodes-earning-list-items">
        {earningLicenses.map(license => <li key={license.licenseId}>
          <a href={operatorContextHref("#/licenses", { licenseId: createLicenseRouteRef(identity, license.licenseId) })}>
            <span className="nodes-earning-license-name">{licenseDisplayName(license.alias, license.licenseId)}</span>
            <span className="nodes-earning-license-id">{maskIdentifier(license.licenseId, masked, 8, 6)}</span>
          </a>
          <strong>{formatRewardsUsd(license.rewards7dMicros)}</strong>
        </li>)}
      </ul> : <p className="nodes-unassigned-note">{node.unreportedRewardCount > 0 ? "Earning licenses can’t be confirmed from this scan." : "No licenses on this node recorded 7D rewards."}</p>}
    </section>
  </aside>;
}

export function NodesWorkspace({ scan = EMPTY_SCAN, historyContext }: NodesWorkspaceProps) {
  const { context, updateContext } = useOperatorContext();
  const identity = historyContext?.identity ?? "anonymous";
  const { masked } = useLicenseIdsMasked(identity);
  const [urlState, setUrlState] = useState(() => parseNodesViewState());
  const [sort, setSort] = useState<NodeSort>("rewards-desc");
  const [page, setPage] = useState(1);
  const [openedNodeId, setOpenedNodeId] = useState<string | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);

  const completeScan = isCompleteFleetScan(scan.data) ? scan.data : null;
  const summary = useMemo(() => completeScan ? summarizeNodeRewards(completeScan) : null, [completeScan]);
  const query = urlState.query;
  const filteredNodes = useMemo(
    () => (summary?.nodes ?? []).filter(node => matchesNodeSearch(node, query)),
    [query, summary],
  );
  const sortedNodes = useMemo(() => filteredNodes.slice().sort((left, right) => {
    if (sort === "licenses-desc") return right.licenseCount - left.licenseCount || left.nodeId.localeCompare(right.nodeId);
    if (sort === "earning-desc") {
      const countOrder = (right.earningLicenseCount ?? -1) - (left.earningLicenseCount ?? -1);
      return countOrder || compareRewards(left.rewards7dMicros, right.rewards7dMicros) || left.nodeId.localeCompare(right.nodeId);
    }
    return compareRewards(left.rewards7dMicros, right.rewards7dMicros) || left.nodeId.localeCompare(right.nodeId);
  }), [filteredNodes, sort]);
  const pageCount = Math.max(1, Math.ceil(sortedNodes.length / NODE_PAGE_SIZE));
  const pageNodes = sortedNodes.slice((page - 1) * NODE_PAGE_SIZE, page * NODE_PAGE_SIZE);
  const contextLicenseId = historyContext?.identity
    ? resolveLicenseRouteRef(historyContext.identity, context.licenseId)
    : context.licenseId;
  const linkedNode = summary?.nodes.find(node => node.licenses.some(license => license.licenseId === contextLicenseId)) ?? null;
  const selectedNode = (openedNodeId ? summary?.nodes.find(node => node.nodeId === openedNodeId) : null) ?? linkedNode;

  useEffect(() => {
    const sync = () => setUrlState(parseNodesViewState());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => { setPage(1); }, [query, sort]);

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const updateQuery = (value: string) => {
    const next = { ...urlState, query: normalizeNodesQuery(value), filter: "all" as const, sort: "rewards-desc" as const };
    setUrlState(next);
    setOpenedNodeId(null);
    if (typeof window !== "undefined") window.location.hash = buildNodesHash(next, { ...context, licenseId: null });
  };

  const exportNodes = () => {
    if (!completeScan || !summary || !sortedNodes.length) return;
    const observed = completeScan.fetchedAt.slice(0, 10) || "unknown";
    downloadCsv(`nodehub-node-rewards-${observed}.csv`, [
      "node_id",
      "licenses_on_node",
      "earning_licenses_7d",
      "rewards_7d_micros",
      "scan_fetched_at_utc",
    ], sortedNodes.map(node => [
      node.nodeId,
      node.licenseCount,
      node.earningLicenseCount ?? "",
      node.rewards7dMicros?.toString() ?? "",
      completeScan.fetchedAt,
    ]));
  };

  const rows = pageNodes.map(node => [
    <div className="nodes-node-cell">
      <button
        ref={element => { if (node.nodeId === selectedNode?.nodeId) openerRef.current = element; }}
        type="button"
        className="nodes-node-trigger"
        aria-label={`View rewards for node ${maskIdentifier(node.nodeId, masked, 9, 6)}`}
        aria-pressed={selectedNode?.nodeId === node.nodeId}
        onClick={event => { openerRef.current = event.currentTarget; setOpenedNodeId(node.nodeId); }}
      >
        <span className="nodes-node-name">Node {maskIdentifier(node.nodeId, masked, 9, 6)}</span>
        <span className="nodes-node-secondary">View earning license rewards <ArrowUpRight size={13} aria-hidden="true" /></span>
      </button>
    </div>,
    <span>{node.licenseCount.toLocaleString()}</span>,
    <span className={node.earningLicenseCount == null ? "nodes-unavailable" : undefined}>{node.earningLicenseCount == null ? "Not returned" : node.earningLicenseCount.toLocaleString()}</span>,
    <span className={node.rewards7dMicros == null ? "nodes-unavailable" : undefined}>{formatRewardsUsd(node.rewards7dMicros)}</span>,
  ]);

  const scopeLabel = completeScan
    ? `Complete scan · received ${formatTimestampUtc(completeScan.fetchedAt)} UTC`
    : "Complete scan required for node totals";
  const searchLabel = `Search node, license alias, or license ID`;
  const totalPages = pageCount.toLocaleString();

  return <div className="nodes-workspace space-y-5">
    <section className="nodes-operations-header" aria-labelledby="nodes-operations-title">
      <div>
        <h2 id="nodes-operations-title">Rewards by node</h2>
        <p className="panel-note mt-1">Each 7D total sums rewards from the earning licenses assigned to that node.</p>
      </div>
      <div className="nodes-coverage-actions">
        <span className="nodes-coverage-pill" title={completeScan ? `Received ${formatTimestampUtc(completeScan.fetchedAt)} UTC` : undefined}>{scopeLabel}</span>
        <FleetScanControl analysis={scan} compact purpose="node-rewards" />
      </div>
    </section>

    {summary?.licensesWithoutNodeId ? <p className="nodes-unassigned-note" role="status">{summary.licensesWithoutNodeId.toLocaleString()} license{summary.licensesWithoutNodeId === 1 ? "" : "s"} had no node ID in this scan and are excluded from node totals.</p> : null}

    <div className={`nodes-layout${selectedNode ? " has-detail" : ""}`}>
      <Card className="table-panel nodes-table-panel">
        <CardHeader className="gap-3">
          <div className="nodes-table-heading">
            <div>
              <CardTitle>Node reward totals</CardTitle>
              <p className="panel-note mt-1">Totals appear only after a complete scan. Select a node to see its earning licenses.</p>
            </div>
            <Button variant="outline" size="sm" disabled={!completeScan || !sortedNodes.length} onClick={exportNodes}>
              <Download size={14} aria-hidden="true" />Export nodes
            </Button>
          </div>
          <div className="nodes-controls">
            <label className="nodes-search-field">
              <span>{searchLabel}</span>
              <div><Search size={16} aria-hidden="true" /><input name="nodes-search" aria-label={searchLabel} type="search" maxLength={120} autoComplete="off" placeholder="Node, license alias, or license ID" value={query} onChange={event => updateQuery(event.target.value)} /></div>
            </label>
            {query && <Button variant="ghost" size="icon" aria-label="Clear node search" onClick={() => updateQuery("")}><X size={15} aria-hidden="true" /></Button>}
            <label className="nodes-select-field">
              <span>Sort</span>
              <select aria-label="Sort nodes" value={sort} onChange={event => setSort(event.target.value as NodeSort)}>
                {NODE_SORTS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>
        </CardHeader>
        <CardContent>
          <p className="nodes-table-meta" role="status" aria-live="polite">
            {completeScan ? `${pageNodes.length.toLocaleString()} nodes shown · ${sortedNodes.length.toLocaleString()} ${query ? "matches" : "nodes"} · ${scopeLabel}` : "A complete scan is needed before node totals can be calculated."}
          </p>
          <DataTable
            label="Rewards by node"
            headers={["Node", "Licenses on node", "Earning licenses", "7D rewards"]}
            rows={completeScan ? rows : []}
            empty={!completeScan
              ? "Run a complete fleet scan to group licenses and calculate rewards for each node."
              : summary?.nodes.length === 0
                ? "No node IDs were returned in the complete scan."
                : "No nodes match this search."}
          />
          {completeScan && sortedNodes.length > NODE_PAGE_SIZE && <nav aria-label="Node reward pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]">
            <span aria-live="polite">Page {page.toLocaleString()} of {totalPages}</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button>
              <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage(value => value + 1)}>Next</Button>
            </div>
          </nav>}
        </CardContent>
      </Card>

      {selectedNode && <NodeRewardsDetail
        node={selectedNode}
        identity={identity}
        masked={masked}
        onClose={() => {
          setOpenedNodeId(null);
          updateContext({ licenseId: null });
          window.requestAnimationFrame(() => openerRef.current?.focus({ preventScroll: true }));
        }}
        opener={openerRef}
      />}
    </div>
  </div>;
}
