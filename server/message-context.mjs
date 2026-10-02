// Provider arrays are not an ordering contract. Preserve up to nanosecond
// precision; message IDs cannot establish order between participants.
export function messageTime(message) {
  const milliseconds = Date.parse(message.sentAt);
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(message.sentAt)?.[1] ?? "";
  if (!Number.isFinite(milliseconds) || fraction.length > 9) throw new Error("MESSAGING_MESSAGE_TIME_INVALID");
  return BigInt(milliseconds) * 1_000_000n + BigInt(fraction.padEnd(9, "0").slice(3) || "0");
}

export function orderMessages(messages) {
  return messages.map(message => ({ message, time: messageTime(message) }))
    .sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.message.id.localeCompare(b.message.id))
    .map(entry => entry.message);
}

export function replyContext(messages, limit = 8) {
  const ordered = orderMessages(messages);
  const latest = ordered.at(-1) ?? null;
  const recent = ordered.slice(-limit);
  const ownerIndex = ordered.findLastIndex(message => message.isMine);
  const completeUnanswered = ordered.slice(ownerIndex + 1);
  const unanswered = completeUnanswered.slice(-limit);
  const boundary = ordered[ownerIndex] ?? ordered[0];
  // Include both sides of a tied owner/inbound boundary even if ID sorting
  // placed the owner last. A later unambiguous owner answer resolves old ties.
  const ambiguous = Boolean(boundary) && ordered.some((message, index) => index > 0
    && messageTime(message) >= messageTime(boundary)
    && messageTime(message) === messageTime(ordered[index - 1])
    && message.isMine !== ordered[index - 1].isMine);
  return { ordered, latest, recent, unanswered, ambiguous, truncated: completeUnanswered.length > limit };
}
