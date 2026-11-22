// The panel's reads and owner decisions. Same-origin, cookie-authenticated.
export type AgentModel = { id: string; label: string; note: string };
export type AgentStatus =
  | { available: false }
  | { available: true; ownerKey: string; writes: boolean; leaseReview?: boolean; leaseRevoke?: boolean; waiting: number; model: string; models: AgentModel[]; limits: { turnsToday: number; dailyTurns: number; monthUsd: number; monthlyUsd: number } };
export type AgentConversation = { sessionId: string; title: string; updatedAt: number; createdAt: number };
export type ActionState = "prepared" | "approved" | "rejected" | "executing" | "verified" | "unconfirmed" | "failed" | "expired";
export type AgentAction = {
  id: string; kind: "message_reply" | "queue_reply" | "lease_revoke"; state: ActionState; digest: string; summary: string;
  recipient: string | null; licenseId: string | null; decision: "send" | "reject" | null; body: string | null;
  replyingTo: { text: string; sentAt: string | null } | null; expiresAt: string; reason: string | null;
  leases?: LeaseBatch | null;
};

export type HeldReason = { reason: string; label: string | null; count: number };
export type LeaseReview = {
  reviewId: string; state: "surveyed" | "checking" | "complete" | "failed" | string; reason: string | null; windowDays: number; asOf: string | null;
  criteria: { definition: string; meaning: string } | null;
  totalLicenses: number | null; leased: number | null; checked: number; toCheck: number; eligible: number;
  held: { reason: string; label: string; count: number }[];
  history: { since: string | null; days: number | null; controls: number; proven?: boolean } | null;
  completedAt: string | null; fresh: boolean; retryAfterMs: number; pause: string | null; help?: string;
};
export type LeaseItem = {
  licenseId: string; name: string | null; verdict: string | null; label: string | null; proof: string | null;
  lastCheckIn: string | null; leaseStart: string | null; leaseEnd: string | null; claimed: unknown; groups: unknown;
  daysObserved: number | null; daysOnline: number | null; earnedMicros: string | number | null;
};
export type LeaseBatch = {
  reviewId: string; count: number; eligible: number; windowDays: number; rule: string | null; caution: string | null; checkedInRecently: number; phrase: string;
  state: "proposed" | "running" | "finished" | "stopped" | string; reason: string | null;
  counts: Partial<Record<"queued" | "dispatching" | "revoked" | "failed" | "skipped" | "already_ended" | "unconfirmed", number>>;
  reasons: HeldReason[];
  left?: number; done?: boolean;
};
export type LeaseRevokeItem = { licenseId: string; state: string; reason: string | null; label: string | null; name: string | null; lastCheckIn: string | null; leaseEnd: string | null };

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
export const decideAction = (id: string, decision: "approve" | "reject", digest: string, acknowledgement?: string) => call<AgentAction>(`actions/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify(acknowledgement === undefined ? { decision, digest } : { decision, digest, acknowledgement }) });
export const getLeaseReview = (id: string, signal?: AbortSignal) => call<LeaseReview>(`lease-reviews/${encodeURIComponent(id)}`, { signal });
export const getLeaseReviewItems = (id: string, after: string | null, signal?: AbortSignal) => call<{ items: LeaseItem[]; next: string | null }>(`lease-reviews/${encodeURIComponent(id)}/items${after ? `/${encodeURIComponent(after)}` : ""}`, { signal });
export const getLeaseRevokeList = (id: string, after: number | null, signal?: AbortSignal) => call<{ items: LeaseRevokeItem[]; next: number | null }>(`actions/${encodeURIComponent(id)}/list${after === null ? "" : `/${after}`}`, { signal });
export const stopAction = (id: string) => call<AgentAction>(`actions/${encodeURIComponent(id)}/stop`, { method: "POST", body: "{}" });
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
  AGENT_PHRASE_REQUIRED: "The confirmation text didn’t match. Type it exactly as shown.",
  AGENT_LEASE_REVOKE_DISABLED: "Ending leases is switched off right now.",
  AGENT_LEASE_REVIEW_UNAVAILABLE: "Inactive-license reports aren’t available right now.",
  AGENT_REVIEW_NOT_FOUND: "This report is no longer available. Ask the agent to run it again.",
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
