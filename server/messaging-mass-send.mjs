import { ProviderError, PROVIDER_RESPONSE_BYTE_CEILING } from "./provider-http.mjs";
import { normalizeMassMessageRecipientRow } from "./messaging-mass-recipients.mjs";
import { assertMessagingConversations } from "./schemas.mjs";

// The portal sends a broadcast with one function call, not a loop of
// messaging_send_message. Lease ids are explicit; there is no "all" flag.
export const MESSAGING_MASS_SEND_PATH = "/functions/v1/messaging_mass_message_send";
export const MESSAGING_MASS_CONVERSATIONS_PATH = "/rest/v1/rpc/messaging_conversations_list";
export const MESSAGING_MASS_SEND_CONTRACT = Object.freeze({
  id: "messaging.massSend",
  path: MESSAGING_MASS_SEND_PATH,
  method: "POST",
  bulkSendImplemented: true,
});

// The provider's lease-list cap is not published. The first accepted chunk stays
// small, then later chunks grow. One bulk call per tenant is spaced by the
// minimum interval. A real 429 waits longer and does not grow the chunk.
export const BULK_CHUNK_RAMP = Object.freeze([10, 50, 200, 500]);
export const BULK_MIN_INTERVAL_MS = 10_000;
export const BULK_RATE_LIMIT_BACKOFF_MS = 60_000;
export const MASS_DELIVERY_UNCONFIRMED = "MASS_DELIVERY_UNCONFIRMED";
// The full uno conversation list and the mass-recipients refetch are the two
// reads that return the whole audience. They use the transport ceiling. Every
// other provider call keeps the Worker default.
export const MASS_AUDIENCE_READ_MAX_BYTES = PROVIDER_RESPONSE_BYTE_CEILING;
export const MASS_CONVERSATIONS_TIMEOUT_MS = 30_000;
export const LEASE_CHANGED = "LEASE_CHANGED";

export function bulkChunkSize(completedBatches) {
  const index = Number.isInteger(completedBatches) && completedBatches > 0
    ? Math.min(completedBatches, BULK_CHUNK_RAMP.length - 1)
    : 0;
  return BULK_CHUNK_RAMP[index];
}

export function assertMassSendResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Number.isInteger(body.sentCount) || body.sentCount < 0) {
    throw new ProviderError("MESSAGING_MASS_SEND_RESULT_INVALID", 502);
  }
  if (body.code === "MESSAGING_NOT_OPTED_IN" || body.error === "MESSAGING_NOT_OPTED_IN") {
    throw new ProviderError("MESSAGING_NOT_OPTED_IN", 409);
  }
  return { sentCount: body.sentCount };
}

export function isMassRateLimit(error) {
  return error?.status === 429
    || error?.code === "PROVIDER_HTTP_429"
    || error?.code === "MESSAGING_RATE_LIMITED"
    || error?.code === "MESSAGING_BROADCAST_RATE_LIMITED";
}

export function isMassOptInRefusal(error) {
  return error?.code === "MESSAGING_NOT_OPTED_IN" || error?.code === "MY_OPT_IN_REQUIRED";
}

export function massLeaseIndex(rows) {
  const byLicense = new Map();
  for (const row of rows ?? []) {
    const normalized = normalizeMassMessageRecipientRow(row);
    if (!normalized || byLicense.has(normalized.licenseId)) continue;
    byLicense.set(normalized.licenseId, normalized);
  }
  return byLicense;
}

// A stored lease that no longer matches the fresh mass-recipients row cannot be
// sent. A missing lease is backfilled. Sent rows are not classified here.
export function classifyRecipientLease(recipient, byLicense) {
  const current = byLicense.get(recipient.licenseId);
  if (!current) return { action: "fail", errorCode: LEASE_CHANGED };
  if (recipient.leaseId && recipient.leaseId !== current.leaseId) return { action: "fail", errorCode: LEASE_CHANGED };
  return { action: "backfill", leaseId: current.leaseId, conversationId: current.conversationId ?? null };
}

// Pre-send exclusion compares the body only. Post-send verification also
// requires the conversation's last message to land at or after dispatch.
// Bodies keep their line breaks, so the comparison ignores whitespace layout in
// case the provider stores \r\n or trims lines differently.
const sameBodyText = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null;

export function deliveredConversationIds(conversations, body, sinceMs = null) {
  const ids = new Set();
  const expected = sameBodyText(body);
  for (const row of conversations ?? []) {
    if (typeof row?.id !== "string" || !row.id || expected === null || sameBodyText(row.lastMessageBody) !== expected) continue;
    if (sinceMs !== null) {
      const at = Date.parse(row.lastMessageAt ?? "");
      if (!Number.isFinite(at) || at < sinceMs) continue;
    }
    ids.add(row.id);
  }
  return ids;
}

export function planMassTargets({ licenseIds, byLicense, deliveredIds, limit }) {
  const failed = [];
  const already = [];
  const ready = [];
  for (const licenseId of licenseIds) {
    const row = byLicense.get(licenseId);
    if (!row) {
      failed.push({ licenseId, errorCode: LEASE_CHANGED });
      continue;
    }
    if (row.conversationId && deliveredIds?.has(row.conversationId)) {
      already.push(row);
      continue;
    }
    ready.push(row);
  }
  const cap = Number.isInteger(limit) && limit > 0 ? limit : ready.length;
  return { failed, already, chunk: ready.slice(0, cap), remaining: ready.slice(cap) };
}

export async function postMassMessage({ request, session, leaseIds, body }) {
  if (typeof request !== "function") throw new ProviderError("MESSAGING_MASS_SEND_UNAVAILABLE", 503);
  if (!Array.isArray(leaseIds) || leaseIds.length === 0 || new Set(leaseIds).size !== leaseIds.length
    || leaseIds.some(id => typeof id !== "string" || !id)) {
    throw new ProviderError("MESSAGING_MASS_SEND_LEASES_INVALID", 400);
  }
  const response = await request(MESSAGING_MASS_SEND_PATH, {
    method: "POST",
    accessToken: session.accessToken,
    body: { leaseIds, body },
  });
  return assertMassSendResponse(response);
}

export async function readMassConversations(request, session) {
  const rows = await request(MESSAGING_MASS_CONVERSATIONS_PATH, {
    method: "POST",
    accessToken: session.accessToken,
    body: { p_role: "uno" },
    timeoutMs: MASS_CONVERSATIONS_TIMEOUT_MS,
    maxBytes: MASS_AUDIENCE_READ_MAX_BYTES,
  });
  try {
    assertMessagingConversations(rows);
  } catch {
    throw new ProviderError("MESSAGING_MASS_CONVERSATIONS_INVALID", 502);
  }
  return rows;
}
