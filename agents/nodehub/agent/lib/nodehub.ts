/** The agent's only door to NodeHub. It holds no NodeHub credential: just this project's OIDC token. */
import { NodeHubError, explain, helpFor, lost, plainSession, type SessionLike } from "./refusal.ts";
export { NodeHubError, explain, helpFor, lost, plainSession, type SessionLike };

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

