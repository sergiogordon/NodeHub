/**
 * Where the workspace keeps its route.
 *
 * Everything in src/ speaks one route string, `#/section?query` (the hash the
 * Vite build has always used). This module maps it onto the real location:
 *
 * - "hash" mode (the Vite build, the Worker and Node profiles): the route *is*
 *   `location.hash`, exactly as before.
 * - "path" mode (the Next.js front door): the route is `location.pathname` plus
 *   the route's own query keys from `location.search`, so `#/nodes?window=7d`
 *   is the document `/nodes?window=7d`. Search keys that belong to other state
 *   (the license view's `license_*` keys) are kept out of the route string.
 *
 * Readers call `readWorkspaceHash()`, writers call `workspaceHref()` for a link
 * or `navigateWorkspace()` for a programmatic move, and listeners use
 * `subscribeWorkspaceLocation()` instead of `hashchange`.
 */

// Circular with operator-context.ts, which is safe: each side only calls the
// other's functions at run time, never during module evaluation.
import { isValidOperatorContextQuery } from "./operator-context.ts";

export type WorkspaceRoutingMode = "hash" | "path";

/** Query keys that ride on `location.search` but are not part of the route. */
const NON_ROUTE_SEARCH_KEYS = new Set(["license_q", "license_sort", "license_dir", "license_tab"]);
export const WORKSPACE_LOCATION_EVENT = "nodehub:workspace-location";

type Navigator = (url: string, options: { replace: boolean }) => void;

let mode: WorkspaceRoutingMode = "hash";
let navigator: Navigator | null = null;

/** Next.js sets "path" when its workspace modules load; the Vite build never calls it. */
export function setWorkspaceRoutingMode(next: WorkspaceRoutingMode) {
  mode = next;
}

/** Path mode: how to move to another route segment (the Next.js router). */
export function setWorkspaceNavigator(navigate: Navigator | null) {
  navigator = navigate;
}

export function workspaceRoutingMode(): WorkspaceRoutingMode {
  return mode;
}

function splitRoute(route: string) {
  const question = route.indexOf("?");
  return question < 0 ? { path: route, query: "" } : { path: route.slice(0, question), query: route.slice(question + 1) };
}

/** `/nodes` + `?window=7d&license_q=x` → `#/nodes?window=7d`. Exported for tests. */
export function pathToWorkspaceHash(pathname: string, search: string): string {
  const section = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!section || section.includes("/")) return "";
  const params = new URLSearchParams(search);
  for (const key of NON_ROUTE_SEARCH_KEYS) params.delete(key);
  const query = params.toString();
  const route = `#/${section}${query ? `?${query}` : ""}`;
  // A document query can carry keys the route never accepts (a tracking
  // parameter, say). The hash build treated an invalid query as "no route";
  // a path still names its section, so keep the section and drop the query.
  return isValidOperatorContextQuery(route) ? route : `#/${section}`;
}

/** `#/nodes?window=7d` → `/nodes?window=7d`. Anything else is returned unchanged. Exported for tests. */
export function workspaceHashToPath(href: string): string {
  if (!href.startsWith("#/")) return href;
  const { path, query } = splitRoute(href.slice(1));
  return `${path}${query ? `?${query}` : ""}`;
}

/** The current route string, `#/section?query`, in either mode. */
export function readWorkspaceHash(): string {
  if (typeof window === "undefined") return "";
  if (mode === "hash") return window.location.hash;
  return pathToWorkspaceHash(window.location.pathname, window.location.search);
}

/** A link target for a route string: unchanged in hash mode, a path in path mode. */
export function workspaceHref(href: string): string {
  return mode === "path" ? workspaceHashToPath(href) : href;
}

export function notifyWorkspaceLocation() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WORKSPACE_LOCATION_EVENT));
}

/** Move to a route string. Push by default; `replace` rewrites the current entry. */
export function navigateWorkspace(href: string, { replace = false }: { replace?: boolean } = {}) {
  if (typeof window === "undefined" || !href.startsWith("#/")) return;
  if (mode === "hash") {
    if (!replace) { window.location.hash = href; return; }
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${href}`);
    notifyWorkspaceLocation();
    return;
  }
  let target = workspaceHashToPath(href);
  const targetUrl = new URL(target, window.location.origin);
  const samePath = targetUrl.pathname === window.location.pathname;
  if (samePath) {
    // Staying on the route keeps the search keys that are not route state
    // (the license view's sort and search), as the hash build always did.
    const current = new URLSearchParams(window.location.search);
    for (const key of NON_ROUTE_SEARCH_KEYS) for (const value of current.getAll(key)) targetUrl.searchParams.append(key, value);
    target = `${targetUrl.pathname}${targetUrl.search}`;
  }
  if (target === `${window.location.pathname}${window.location.search}` && !window.location.hash) return;
  if (samePath || !navigator) {
    // A query-only change stays on the same route segment: update the URL
    // directly (Next.js keeps its router in sync with native history calls).
    if (replace) window.history.replaceState(null, "", target);
    else window.history.pushState(null, "", target);
    notifyWorkspaceLocation();
    return;
  }
  navigator(target, { replace });
}

/** Run `listener` whenever the route string may have changed. Returns an unsubscribe. */
export function subscribeWorkspaceLocation(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  // Hash mode keeps listening to exactly what it always did; path mode hears
  // back/forward (popstate) and this module's own moves.
  const native = mode === "hash" ? "hashchange" : "popstate";
  window.addEventListener(native, listener);
  window.addEventListener(WORKSPACE_LOCATION_EVENT, listener);
  return () => {
    window.removeEventListener(native, listener);
    window.removeEventListener(WORKSPACE_LOCATION_EVENT, listener);
  };
}
