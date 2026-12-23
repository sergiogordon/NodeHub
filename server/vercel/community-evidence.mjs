/**
 * Dispatch evidence for Community Manager sends.
 *
 * A delivery is only "confirmed" when readback finds a message that is tied to a
 * RECORDED dispatch attempt: sent by the session's own subject, with the exact
 * body, not present in the pre-dispatch baseline, inside the attempt's time
 * window, not already credited to another recipient row, and unique. Anything
 * else (no match, several matches, overlapping attempt on the same lease) stays
 * unconfirmed, and unconfirmed recipients are never retried automatically.
 *
 * The evidence is written BEFORE the POST (marker `DISPATCHING`) and kept after
 * it (marker `DELIVERY_UNCONFIRMED`) in the recipient's `error` column, so no
 * schema change is needed.
 */

export const DISPATCHING_MARKER = "DISPATCHING";
export const UNCONFIRMED_MARKER = "DELIVERY_UNCONFIRMED";
const SKEW_BEFORE_MS = 10_000;
const SKEW_AFTER_MS = 60_000;
const OPEN_WINDOW_MS = 120_000;
const BASELINE_IDS = 40;

const sameBodyText = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null);

/** Build the pre-dispatch evidence from a conversation read taken before the POST. */
export function buildDispatchEvidence({ dispatchId, startedAt, subjectId, conversation }) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const ids = messages
    .map((m) => m?.id)
    .filter((id) => typeof id === "string")
    .slice(-BASELINE_IDS);
  return { v: 1, d: dispatchId, t: startedAt, s: subjectId, b: ids };
}

export function encodeEvidence(marker, evidence) {
  return `${marker}|${JSON.stringify(evidence)}`;
}

/** Returns the evidence object, or null when the error text has none / is malformed. */
export function decodeEvidence(errorText) {
  if (typeof errorText !== "string") return null;
  const m = errorText.match(/^(?:DISPATCHING|DELIVERY_UNCONFIRMED)\|(\{.*\})$/s);
  if (!m) return null;
  try {
    const e = JSON.parse(m[1]);
    if (e?.v !== 1 || typeof e.d !== "string" || !Number.isFinite(e.t) || typeof e.s !== "string" || !Array.isArray(e.b)) return null;
    return e;
  } catch {
    return null;
  }
}

export function isUnresolvedAttempt(errorText) {
  return typeof errorText === "string" && (errorText.startsWith(`${DISPATCHING_MARKER}|`) || errorText.startsWith(UNCONFIRMED_MARKER));
}

/**
 * @param {object} p
 * @param {object|null} p.conversation  readback record (`messages` with id/senderUserId/body/sentAt)
 * @param {string} p.body               exact body that was dispatched
 * @param {object|null} p.evidence      recorded dispatch evidence
 * @param {string} p.subjectId          the current session's subject
 * @param {number} p.nowMs
 * @param {string|null} [p.responseMessageId]  id from the POST response, if any
 * @param {Iterable<string>} [p.excludeMessageIds] ids already credited elsewhere
 * @param {boolean} [p.overlapping]     another unresolved attempt targets this lease
 * @returns {{ state: "confirmed", messageId: string, sentAt: string } | { state: "unconfirmed", reason: string }}
 */
export function verifyDispatchEvidence({
  conversation,
  body,
  evidence,
  subjectId,
  nowMs,
  responseMessageId = null,
  excludeMessageIds = [],
  overlapping = false,
}) {
  if (!evidence) return { state: "unconfirmed", reason: "no_dispatch_record" };
  if (evidence.s !== subjectId) return { state: "unconfirmed", reason: "sender_mismatch" };
  if (overlapping) return { state: "unconfirmed", reason: "overlapping_attempt" };
  const expected = sameBodyText(body);
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  if (!expected || messages.length === 0) return { state: "unconfirmed", reason: "no_match" };
  const baseline = new Set(evidence.b);
  const excluded = new Set(excludeMessageIds);
  const from = evidence.t - SKEW_BEFORE_MS;
  const to = (Number.isFinite(evidence.e) ? evidence.e : evidence.t + OPEN_WINDOW_MS) + SKEW_AFTER_MS;
  const candidates = messages.filter((m) => {
    if (!m || typeof m.id !== "string" || m.senderUserId !== subjectId) return false;
    if (baseline.has(m.id) || excluded.has(m.id)) return false;
    if (sameBodyText(m.body) !== expected) return false;
    const at = Date.parse(m.sentAt ?? "");
    return Number.isFinite(at) && at >= from && at <= Math.min(to, nowMs + SKEW_AFTER_MS);
  });
  if (responseMessageId) {
    const exact = candidates.find((m) => m.id === responseMessageId);
    if (exact && candidates.length === 1) return { state: "confirmed", messageId: exact.id, sentAt: exact.sentAt };
  }
  if (candidates.length === 1) return { state: "confirmed", messageId: candidates[0].id, sentAt: candidates[0].sentAt };
  return { state: "unconfirmed", reason: candidates.length === 0 ? "no_match" : "ambiguous" };
}
