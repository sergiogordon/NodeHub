import { ProviderError } from "./provider-http.mjs";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const WALLET_MASK = /^0x([0-9a-fA-F]{2,})[\u2026.]{1,3}([0-9a-fA-F]{2,})$/i;
const LICENSE_SHORT = /^L-([0-9a-fA-F]{4})$/i;

export function abbreviateLicenseIdentifier(value) {
  if (typeof value !== "string" || !value) return "";
  return value.length > 8 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

function normalizeQuery(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function walletMaskMatch(candidate, prefix, suffix) {
  const lower = candidate.toLowerCase();
  if (!lower.startsWith("0x")) return false;
  const body = lower.slice(2);
  return body.startsWith(prefix.toLowerCase()) && body.endsWith(suffix.toLowerCase());
}

function licenseShortMatch(candidate, suffix) {
  const lower = candidate.toLowerCase();
  return lower.endsWith(suffix.toLowerCase()) || lower.includes(suffix.toLowerCase());
}

/**
 * Match a short operator display (wallet mask, L-58F6, abbreviated license id)
 * against rows from messaging_conversations_list.
 */
export function matchMessagingConversationQuery(query, rows, { subjectId } = {}) {
  const needle = normalizeQuery(query);
  if (!needle) throw new ProviderError("ULO_REPLY_RESOLVE_QUERY_INVALID", 400);
  const candidates = (rows ?? []).filter(row => {
    if (subjectId && row.unoUserId !== subjectId) return false;
    if (row.isArchived === true) return false;
    return true;
  });
  const matches = [];
  for (const row of candidates) {
    const conversationId = row.id ?? row.conversationId;
    const licenseId = row.licenseId;
    const alias = row.licenseAlias ?? row.alias ?? null;
    if (!ID.test(conversationId ?? "") || !ID.test(licenseId ?? "")) continue;
    const lowered = needle.toLowerCase();
    if (conversationId === needle || conversationId.toLowerCase() === lowered) {
      matches.push({ conversationId, licenseId, alias });
      continue;
    }
    if (licenseId === needle || licenseId.toLowerCase() === lowered) {
      matches.push({ conversationId, licenseId, alias });
      continue;
    }
    if (alias && (alias === needle || alias.toLowerCase() === lowered)) {
      matches.push({ conversationId, licenseId, alias });
      continue;
    }
    if (abbreviateLicenseIdentifier(licenseId).toLowerCase() === lowered.replace(/\.\.\./g, "…")) {
      matches.push({ conversationId, licenseId, alias });
      continue;
    }
    const walletMask = WALLET_MASK.exec(needle);
    if (walletMask && walletMaskMatch(licenseId, walletMask[1], walletMask[2])) {
      matches.push({ conversationId, licenseId, alias });
      continue;
    }
    const licenseShort = LICENSE_SHORT.exec(needle);
    if (licenseShort && (licenseShortMatch(licenseId, licenseShort[1]) || (alias && licenseShortMatch(alias, licenseShort[1])))) {
      matches.push({ conversationId, licenseId, alias });
    }
  }
  const unique = [...new Map(matches.map(row => [row.conversationId, row])).values()];
  if (!unique.length) throw new ProviderError("ULO_REPLY_RESOLVE_NOT_FOUND", 404);
  if (unique.length > 1) throw new ProviderError("ULO_REPLY_RESOLVE_AMBIGUOUS", 409);
  return unique[0];
}

export function parseComposeTarget(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
  const conversationId = typeof body.conversationId === "string" && body.conversationId ? body.conversationId : null;
  const licenseId = typeof body.licenseId === "string" && body.licenseId ? body.licenseId : null;
  const licenseAlias = typeof body.licenseAlias === "string" && body.licenseAlias ? body.licenseAlias : null;
  const keys = [conversationId, licenseId, licenseAlias].filter(Boolean);
  if (keys.length !== 1) throw new ProviderError("ULO_REPLY_TARGET_INVALID", 400);
  return { conversationId, licenseId, licenseAlias };
}
