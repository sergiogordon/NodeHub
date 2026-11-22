// The panel's reads and owner decisions. Same-origin, cookie-authenticated.
export type AgentModel = { id: string; label: string; note: string };
export type AgentStatus =
  | { available: false }
  | { available: true; ownerKey: string; writes: boolean; waiting: number; model: string; models: AgentModel[]; limits: { turnsToday: number; dailyTurns: number; monthUsd: number; monthlyUsd: number } };
export type AgentConversation = { sessionId: string; title: string; updatedAt: number; createdAt: number };
export type ActionState = "prepared" | "approved" | "rejected" | "executing" | "verified" | "unconfirmed" | "failed" | "expired";
export type AgentAction = {
  id: string; kind: "message_reply" | "queue_reply"; state: ActionState; digest: string; summary: string;
  recipient: string | null; licenseId: string | null; decision: "send" | "reject" | null; body: string | null;
  replyingTo: { text: string; sentAt: string | null } | null; expiresAt: string; reason: string | null;
};

export class AgentApiError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/agent/${path}`, {
    credentials: "same-origin", cache: "no-store", ...init,
    ...(init.body ? { headers: { "content-type": "application/json" } } : {}),
  });
  const body = await response.json().catch(() => null) as { ok?: boolean; data?: T; error?: { code?: string } } | null;
  if (!response.ok || !body?.ok) throw new AgentApiError(body?.error?.code ?? "AGENT_REQUEST_FAILED", response.status);
  return body.data as T;
}

export const getAgentStatus = (signal?: AbortSignal) => call<AgentStatus>("status", { signal });
export const getConversations = (signal?: AbortSignal) => call<{ conversations: AgentConversation[] }>("conversations", { signal }).then(data => data.conversations);
export const setAgentModel = (model: string) => call<{ model: string }>("settings", { method: "POST", body: JSON.stringify({ model }) });
export const getAction = (id: string, signal?: AbortSignal) => call<AgentAction>(`actions/${encodeURIComponent(id)}`, { signal });
export const decideAction = (id: string, decision: "approve" | "reject", digest: string) => call<AgentAction>(`actions/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ decision, digest }) });
export async function endConversation(sessionId: string) {
  const response = await fetch(`/eve/v1/session/${encodeURIComponent(sessionId)}/end`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" });
  if (!response.ok && response.status !== 404 && response.status !== 409) throw new AgentApiError("AGENT_REQUEST_FAILED", response.status);
}

const MESSAGES: Record<string, string> = {
  AGENT_DAILY_LIMIT: "You’ve reached today’s message limit. It resets at midnight UTC.",
  AGENT_MONTHLY_LIMIT: "The agent’s monthly budget is used up. It resets on the 1st.",
  AGENT_MESSAGE_INVALID: "That message couldn’t be sent. Keep it to plain text under 4,000 characters.",
  AGENT_SESSION_NOT_FOUND: "This conversation is no longer available. Start a new one.",
  session_not_active: "This conversation has ended. Start a new one.",
  session_stranded: "This conversation was made by an older version of the agent. Start a new one.",
  session_expired: "This conversation’s history has expired. Start a new one.",
  SIGN_IN_REQUIRED: "Your NodeHub session has ended. Sign in again to continue.",
  AGENT_UNAVAILABLE: "The agent isn’t available for this account.",
  PROVIDER_SESSION_RECONNECT_REQUIRED: "Reconnect your uNetwork account, then try again.",
  AGENT_UPSTREAM_UNAVAILABLE: "The agent can’t be reached right now. Try again in a moment.",
  AGENT_ACTION_EXPIRED: "This approval expired. Ask the agent to prepare it again.",
  AGENT_ACTION_ALREADY_DECIDED: "This was already decided.",
  AGENT_ACTION_CHANGED: "This action changed. Ask the agent to prepare it again.",
  AGENT_WRITES_DISABLED: "Sending is switched off right now.",
};
const STALE = new Set(["AGENT_SESSION_NOT_FOUND", "session_not_active", "session_stranded", "session_expired"]);
export function agentErrorCode(error: unknown): string {
  if (error instanceof AgentApiError) return error.code;
  if (error && typeof error === "object") {
    const { body, code } = error as { body?: unknown; code?: unknown };
    if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body) as { code?: unknown };
        if (typeof parsed.code === "string") return parsed.code;
      } catch { /* not JSON */ }
    }
    if (typeof code === "string") return code;
  }
  return "AGENT_REQUEST_FAILED";
}
const CREDITS = /free tier|insufficient (?:funds|credits)|budget|zero data retention|ZDR/i;
export const agentErrorText = (error: unknown) => (error instanceof Error && CREDITS.test(error.message) ? "The agent’s AI credits aren’t available. Check AI Gateway credits and budget in Vercel, then try again." : undefined) ?? MESSAGES[agentErrorCode(error)] ?? (typeof navigator !== "undefined" && navigator.onLine === false ? "You’re offline. The conversation will continue when you reconnect." : "Something went wrong. Try again.");
export const isStaleConversation = (error: unknown) => STALE.has(agentErrorCode(error));
