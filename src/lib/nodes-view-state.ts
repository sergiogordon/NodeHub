import { readWorkspaceHash } from "./workspace-location.ts";
import { buildOperatorHash, parseOperatorContext, type OperatorContext } from "./operator-context.ts";
import { NODE_FILTER_IDS, NODE_SORT_IDS, type NodeFilter, type NodeSort } from "./nodes-analytics.ts";

/**
 * The addressable view state of the Nodes workspace: the search term, the active
 * filter, and the active sort, carried on the route's own query.
 *
 * The nodes route shares its hash with the operator context (`window`,
 * `license`, `status`). This module owns exactly three keys and leaves the
 * operator context to the module that already validates it: `buildNodesHash`
 * writes the context with `buildOperatorHash`, so a nodes link can never invent,
 * drop, or rewrite one of those keys. Values this module does own are read the
 * same defensive way: allowlisted, bounded, single-valued, and falling back to a
 * default instead of trusting the URL.
 */

export const NODES_ROUTE = "#/nodes";

/**
 * The query keys this module owns on the nodes route. A route that carries view
 * state has to allowlist these keys before the hash is accepted, so the set is
 * exported for that wiring rather than duplicated.
 */
export const NODES_VIEW_STATE_KEYS = ["q", "filter", "sort"] as const;

/** A longer search term than this is rejected whole rather than truncated. */
export const MAX_NODES_QUERY_LENGTH = 120;

export type NodesViewState = {
  query: string;
  filter: NodeFilter;
  sort: NodeSort;
};

export type NodesViewStatePatch = Partial<NodesViewState>;

export const DEFAULT_NODES_VIEW_STATE: NodesViewState = Object.freeze({
  query: "",
  filter: "all",
  sort: NODE_SORT_IDS[0],
});

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/g;
const HAS_CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/;

function hashValue(hash?: string) {
  if (typeof hash === "string") return hash;
  return readWorkspaceHash();
}

function splitHash(hash: string) {
  const question = hash.indexOf("?");
  return question < 0
    ? { route: hash, query: "" }
    : { route: hash.slice(0, question), query: hash.slice(question + 1) };
}

/**
 * A search term is kept as typed, minus control characters, and rejected whole
 * when it is longer than the limit so an oversized link falls back to an empty
 * search instead of a silently shortened one.
 */
export function normalizeNodesQuery(value: string | null): string {
  if (value === null) return DEFAULT_NODES_VIEW_STATE.query;
  const cleaned = value.replace(CONTROL_CHARACTERS, "").trim();
  return cleaned.length > MAX_NODES_QUERY_LENGTH ? DEFAULT_NODES_VIEW_STATE.query : cleaned;
}

function isNodeFilter(value: string | null): value is NodeFilter {
  return value != null && (NODE_FILTER_IDS as readonly string[]).includes(value);
}

function isNodeSort(value: string | null): value is NodeSort {
  return value != null && (NODE_SORT_IDS as readonly string[]).includes(value);
}

/** A repeated key is ambiguous, so it falls back to its default. */
function singleValue(params: URLSearchParams, key: string): string | null {
  return params.getAll(key).length === 1 ? params.get(key) : null;
}

/**
 * Read the nodes view state off a hash. Any other route, a missing query, an
 * unknown value, or a repeated key yields the default for that field, so a
 * hand-edited link can never put the table into a state the UI cannot render.
 */
export function parseNodesViewState(hash?: string): NodesViewState {
  const { route, query } = splitHash(hashValue(hash));
  if (route !== NODES_ROUTE || !query) return { ...DEFAULT_NODES_VIEW_STATE };
  const params = new URLSearchParams(query);
  const filter = singleValue(params, "filter");
  const sort = singleValue(params, "sort");
  return {
    query: normalizeNodesQuery(singleValue(params, "q")),
    filter: isNodeFilter(filter) ? filter : DEFAULT_NODES_VIEW_STATE.filter,
    sort: isNodeSort(sort) ? sort : DEFAULT_NODES_VIEW_STATE.sort,
  };
}

/**
 * Whether the keys this module owns are each present at most once and carry an
 * in-range value. Strict where `parseNodesViewState` is forgiving, exactly as
 * the operator context validates its own query.
 *
 * Only `q`, `filter`, and `sort` are inspected. A nodes hash also carries the
 * operator context, so the keys the route shares belong to the operator-context
 * reader and are left to it: the whole hash is valid when this check and
 * `isValidOperatorContextQuery` both pass, and neither reader silently speaks
 * for the other's keys.
 */
export function isValidNodesViewStateQuery(hash: string): boolean {
  const { route, query } = splitHash(hash);
  if (route !== NODES_ROUTE || !query) return true;
  const params = new URLSearchParams(query);
  for (const key of NODES_VIEW_STATE_KEYS) if (params.getAll(key).length > 1) return false;
  if (params.has("filter") && !isNodeFilter(params.get("filter"))) return false;
  if (params.has("sort") && !isNodeSort(params.get("sort"))) return false;
  const search = params.get("q");
  if (search !== null && (HAS_CONTROL_CHARACTER.test(search) || search.trim().length > MAX_NODES_QUERY_LENGTH)) return false;
  return true;
}

function writeOrDrop(params: URLSearchParams, key: string, value: string, fallback: string) {
  if (value === fallback) params.delete(key);
  else params.set(key, value);
}

/**
 * Build the nodes hash for a view state and the operator context beside it. The
 * context is written by `buildOperatorHash`, so this route keeps exactly one
 * source of truth for `window`, `license`, and `status`, and only default-valued
 * fields are left out of the query. A search term that is out of range, and a
 * filter or sort value that is not allowlisted, are dropped to their default
 * rather than written into a link.
 */
export function buildNodesHash(state: NodesViewStatePatch, context?: OperatorContext): string {
  const safeContext = context ?? parseOperatorContext();
  const contextQuery = buildOperatorHash(NODES_ROUTE, safeContext).split("?")[1] ?? "";
  const params = new URLSearchParams(contextQuery);
  const query = normalizeNodesQuery(state.query ?? DEFAULT_NODES_VIEW_STATE.query);
  const filter = isNodeFilter(state.filter ?? null) ? state.filter as NodeFilter : DEFAULT_NODES_VIEW_STATE.filter;
  const sort = isNodeSort(state.sort ?? null) ? state.sort as NodeSort : DEFAULT_NODES_VIEW_STATE.sort;
  writeOrDrop(params, "q", query, DEFAULT_NODES_VIEW_STATE.query);
  writeOrDrop(params, "filter", filter, DEFAULT_NODES_VIEW_STATE.filter);
  writeOrDrop(params, "sort", sort, DEFAULT_NODES_VIEW_STATE.sort);
  const nextQuery = params.toString();
  return NODES_ROUTE + (nextQuery ? `?${nextQuery}` : "");
}
