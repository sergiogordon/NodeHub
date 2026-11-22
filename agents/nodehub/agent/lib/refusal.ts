/** Pure parts of the NodeHub door: no network, no Node.js APIs, so a workflow body may import them. */
type Auth = { principalId: string; principalType: string; authenticator: string; attributes: Record<string, unknown> } | null;
export type SessionLike = { id: string; parent?: unknown; auth: { current: Auth; initiator: Auth } };

export class NodeHubError extends Error {
  constructor(readonly code: string, readonly status: number, readonly field?: string) { super(code); this.name = "NodeHubError"; }
}

const HELP: Record<string, string> = {
  PROVIDER_SESSION_UNAVAILABLE: "The owner's uNetwork session has ended. Ask them to sign in to NodeHub again, with “remember this device” on, then retry.",
  PROVIDER_SESSION_RECONNECT_REQUIRED: "uNetwork asked for a new sign-in. Ask the owner to reconnect in NodeHub, then retry.",
  AGENT_WRITES_DISABLED: "Actions are switched off. You can still read and draft in the chat.",
  AGENT_APPROVAL_REQUIRED: "The owner has not approved this action in NodeHub.",
  AGENT_ACTION_EXPIRED: "The approval window ended. Prepare the action again.",
  AGENT_ACTION_CHANGED: "The action no longer matches what was prepared. Prepare it again.",
  AGENT_ACTION_REPEATED: "This exact message already went to this person, or may have, in the last few hours. Do not send it again. Tell the owner.",
  AGENT_ACTION_LIMIT: "Too many actions are open or were prepared this hour. Wait for the owner to decide on them.",
  MESSAGING_CONVERSATION_REQUIRED: "There is no existing conversation with this license's user. NodeHub can only reply inside an existing one.",
  MESSAGING_NOT_ELIGIBLE: "This license is not eligible for messaging right now.",
  MESSAGING_DELIVERY_UNCONFIRMED: "An earlier message in this conversation is still unconfirmed. Nothing new can be sent until NodeHub confirms it.",
  MESSAGING_SENDING_UNAVAILABLE: "Sending is not available in this conversation right now. The owner can check it on the Messages page.",
  MY_OPT_IN_REQUIRED: "The owner has messaging turned off in uNetwork.",
  THEIR_OPT_IN_REQUIRED: "The license user has messaging turned off.",
  ULO_REPLY_QUEUE_NOT_FOUND: "That queued draft is no longer pending.",
  ULO_REPLY_DISABLED: "Reply drafting is turned off in Automation settings.",
  AGENT_LEASE_REVIEW_UNAVAILABLE: "Inactive-license reviews are not available right now. Say so; do not guess.",
  AGENT_LEASE_REVOKE_DISABLED: "Ending leases is switched off. You can still survey and report on inactive licenses, but nothing can be ended.",
  AGENT_REVIEW_NOT_FOUND: "That review does not exist, or is not this owner's. Start a new survey.",
  AGENT_GROUPS_UNAVAILABLE: "uNetwork did not return every license’s groups, so a group cannot be safely included or left out right now. Check without groups, or try again later.",
  AGENT_REVIEW_LIMIT: "Too many reviews were started this hour. Ask the owner to try again later.",
  AGENT_REVIEW_RULE_FIXED: "This review already uses a different rule, and a rule cannot change once checking starts. Start a new survey for another rule.",
  AGENT_REVIEW_INCOMPLETE: "The review has not finished checking, so no leases can be proposed from it yet.",
  AGENT_REVIEW_STALE: "This review is older than 24 hours. Run a new survey and check, then propose again.",
  AGENT_LICENSE_NOT_ELIGIBLE: "One of those licenses is not inactive in this review. Nothing was prepared.",
  AGENT_LEASE_NONE_ELIGIBLE: "No license in this review qualified, so there is nothing to end.",
  FLEET_COVERAGE_UNAVAILABLE: "NodeHub could not read the whole fleet from uNetwork just now. Say so; do not guess, and try again later.",
  LICENSE_INVENTORY_BUILDING: "NodeHub is still indexing the licenses. Try again in a minute.",
};

export const helpFor = (code: string): string | undefined => HELP[code];

/** The plain, serializable part of a session that ownerOf needs, so a workflow step can carry it. */
export function plainSession(session: { id: string; parent?: unknown; auth: { current: Auth; initiator: Auth } }): SessionLike {
  return JSON.parse(JSON.stringify({ id: session.id, parent: session.parent ? true : undefined, auth: { current: session.auth.current, initiator: session.auth.initiator } })) as SessionLike;
}

/** Turns a refusal into something the model can explain instead of a stack trace. */
export function explain(error: unknown): { ok: false; error: string; help: string } {
  if (error instanceof NodeHubError) return { ok: false, error: error.code, help: HELP[error.code] ?? (error.field ? `The value of “${error.field}” was not accepted.` : "NodeHub could not do this right now. Say so; do not guess the answer.") };
  return { ok: false, error: "NODEHUB_UNAVAILABLE", help: "NodeHub did not answer. Say so; do not guess the answer." };
}

/** An answer that was lost, not refused. */
export const lost = (result: { code: string; status: number }) => result.code === "NODEHUB_UNAVAILABLE" || result.status >= 500;
