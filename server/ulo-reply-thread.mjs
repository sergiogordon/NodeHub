import { orderMessages, replyContext } from "./message-context.mjs";

export function annotateOperatorMessages(messages, operatorSubjectId) {
  if (!Array.isArray(messages) || !operatorSubjectId) return [];
  return orderMessages(messages.map((message) => ({
    ...message,
    isMine: message?.isMine === true
      || (typeof message?.senderUserId === "string" && message.senderUserId === operatorSubjectId),
  })));
}

// A broadcast lands in every conversation as an operator message, but it does
// not answer anyone. Bodies compare with whitespace layout ignored, the same way
// the mass send matches what it delivered.
export function broadcastBodyText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null;
}

/** Drops operator messages whose body is a known broadcast, so they never count as a reply. */
export function withoutBroadcastEchoes(messages, operatorSubjectId, broadcastTexts) {
  if (!Array.isArray(messages)) return [];
  if (!(broadcastTexts instanceof Set) || broadcastTexts.size === 0) return messages;
  return messages.filter((message) => {
    const mine = message?.isMine === true
      || (typeof message?.senderUserId === "string" && message.senderUserId === operatorSubjectId);
    return !(mine && broadcastTexts.has(broadcastBodyText(message?.body)));
  });
}

export function uloReplyThreadState(messages, operatorSubjectId, { contextLimit = 100 } = {}) {
  const ordered = annotateOperatorMessages(messages, operatorSubjectId);
  if (!ordered.length) return { kind: "skip", reason: "no_inbound" };
  const { latest, unanswered, ambiguous } = replyContext(ordered, contextLimit);
  if (!latest || latest.isMine) {
    return { kind: "skip", reason: "already_answered", latestMessageId: latest?.id ?? null };
  }
  if (!unanswered.length) return { kind: "skip", reason: "no_inbound" };
  const inbound = unanswered.at(-1);
  if (!inbound?.id) return { kind: "skip", reason: "no_inbound" };
  const inboundPreview = typeof inbound.body === "string" ? inbound.body.slice(0, 240) : null;
  const unansweredMessageIds = unanswered.map(message => message.id);
  if (ambiguous) {
    return { kind: "ambiguous", reason: "message_order_ambiguous", inbound, unansweredMessageIds, inboundPreview };
  }
  return { kind: "ready", inbound, unansweredMessageIds, inboundPreview };
}

export const ULO_REPLY_RECENT_MESSAGE_LIMIT = 4;
export const ULO_REPLY_RECENT_MESSAGE_BODY_CAP = 1000;

/** Compact transcript tail for Grok pending review (oldest-to-newest). */
export function compactUloReplyRecentMessages(messages, operatorSubjectId, {
  limit = ULO_REPLY_RECENT_MESSAGE_LIMIT,
  bodyCap = ULO_REPLY_RECENT_MESSAGE_BODY_CAP,
} = {}) {
  const ordered = annotateOperatorMessages(messages, operatorSubjectId);
  if (!ordered.length) return [];
  const tail = ordered.slice(-Math.max(1, limit));
  return tail.map((message) => {
    const body = typeof message.body === "string" ? message.body : "";
    return {
      direction: message.isMine ? "outbound" : "inbound",
      body: body.length > bodyCap ? `${body.slice(0, bodyCap)}…` : body,
      timestamp: typeof message.sentAt === "string" ? message.sentAt : null,
    };
  });
}

/** Returns the first operator message strictly after the referenced inbound id, if any. */
export function outboundAfterInbound(messages, operatorSubjectId, inboundMessageId) {
  if (!inboundMessageId) return null;
  const ordered = annotateOperatorMessages(messages, operatorSubjectId);
  const index = ordered.findIndex(message => message.id === inboundMessageId);
  if (index < 0) return null;
  return ordered.slice(index + 1).find(message => message.isMine) ?? null;
}
