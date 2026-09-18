import type { AccountSession } from "./session";

/** Slash-prefixed hashes belong to the workspace; section anchors stay public. */
export function isWorkspaceHash(hash: string): boolean {
  return hash.startsWith("#/");
}

export type DemoState = "idle" | "loading" | "unavailable" | "error";

export function isDemoSession(session: AccountSession): boolean {
  return session.authenticated && session.demo === true && session.source === "synthetic-fixture";
}
