import type { AccountSession } from "./session";

/** Slash-prefixed hashes belong to the workspace; section anchors stay public. */
export function isWorkspaceHash(hash: string): boolean {
  return hash.startsWith("#/");
}

export type PublicRoute = "home" | "privacy" | "terms" | "not-found";

// A literal mirror of `entryPaths` in server/static-site.mjs and `ENTRY_PATHS`
// in server/runtime/cloudflare-runtime.mjs. Both servers serve the entry
// document for exactly these paths and answer every other extensionless path
// with a 404, so the client has to agree: a path the server 404s must render
// the not-found page rather than a page that self-canonicalizes.
const HOME_PATHS = new Set(["/", "/index.html"]);
const PRIVACY_PATHS = new Set(["/privacy", "/privacy/"]);
const TERMS_PATHS = new Set(["/terms", "/terms/"]);

/**
 * Resolve the public route for a pathname.
 *
 * Matching the servers' set literally (rather than trimming slashes) keeps a
 * path such as `//`, `/privacy//`, or `/terms/extra` a 404 on both sides.
 */
export function publicRouteForPathname(pathname: string): PublicRoute {
  const normalized = pathname === "" ? "/" : pathname;
  if (HOME_PATHS.has(normalized)) return "home";
  if (PRIVACY_PATHS.has(normalized)) return "privacy";
  if (TERMS_PATHS.has(normalized)) return "terms";
  return "not-found";
}

export type DemoState = "idle" | "loading" | "unavailable" | "error";

export function isDemoSession(session: AccountSession): boolean {
  return session.authenticated && session.demo === true && session.source === "synthetic-fixture";
}
