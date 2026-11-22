/** The agent's only door to NodeHub. It holds no NodeHub credential: just this project's OIDC token. */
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
  LICENSE_INVENTORY_BUILDING: "NodeHub is still indexing the licenses. Try again in a minute.",
};

async function serviceToken(): Promise<string> {
  const dev = process.env.NODEHUB_AGENT_DEV_TOKEN;
  if (process.env.EVE_DEV === "1" && !process.env.VERCEL && dev && dev.length >= 32) return dev;
  const { getVercelOidcToken } = await import("@vercel/oidc");
  return getVercelOidcToken();
}

export function ownerOf(session: SessionLike): { accountId: string; subjectId: string; sessionId: string } {
  const { current, initiator } = session.auth;
  // One owner per conversation: whoever opened it must also be speaking now.
  if (!current || !initiator || session.parent) throw new NodeHubError("AGENT_OWNER_REQUIRED", 403);
  for (const auth of [current, initiator]) if (auth.authenticator !== "nodehub-gateway" || auth.principalType !== "user") throw new NodeHubError("AGENT_OWNER_REQUIRED", 403);
  const subjectId = current.attributes.subjectId;
  if (current.principalId !== initiator.principalId || typeof subjectId !== "string" || subjectId !== initiator.attributes.subjectId) throw new NodeHubError("AGENT_OWNER_MISMATCH", 403);
  return { accountId: current.principalId, subjectId, sessionId: session.id };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function callNodeHub<T = unknown>(path: "tool" | "runtime" | "usage", session: SessionLike, extra: Record<string, unknown>, options: { signal?: AbortSignal; attempts?: number } = {}): Promise<T> {
  const base = process.env.NODEHUB_URL;
  if (!base) throw new NodeHubError("NODEHUB_URL_MISSING", 500);
  const body = JSON.stringify({ ...ownerOf(session), ...extra });
  const attempts = options.attempts ?? 4;
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(new URL(`/api/agent/v1/${path}`, base), {
      method: "POST", redirect: "error", cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${await serviceToken()}` },
      body, signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(55_000)]) : AbortSignal.timeout(55_000),
    });
    const parsed = await response.json().catch(() => null) as { ok?: boolean; data?: T; error?: { code?: string }; field?: string } | null;
    if (response.ok && parsed?.ok) return parsed.data as T;
    const code = typeof parsed?.error?.code === "string" ? parsed.error.code : "NODEHUB_UNAVAILABLE";
    // The first turn can start before NodeHub has recorded who opened the conversation.
    if (code === "AGENT_SESSION_NOT_FOUND" && attempt < attempts) { await sleep(attempt * 400); continue; }
    throw new NodeHubError(code, response.status, parsed?.field);
  }
}

/** Turns a refusal into something the model can explain instead of a stack trace. */
export function explain(error: unknown): { ok: false; error: string; help: string } {
  if (error instanceof NodeHubError) return { ok: false, error: error.code, help: HELP[error.code] ?? (error.field ? `The value of “${error.field}” was not accepted.` : "NodeHub could not do this right now. Say so; do not guess the answer.") };
  return { ok: false, error: "NODEHUB_UNAVAILABLE", help: "NodeHub did not answer. Say so; do not guess the answer." };
}
