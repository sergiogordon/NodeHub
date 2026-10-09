import { orderMessages, messageTime } from "./message-context.mjs";

export const SUPPORT_CONTEXT_HOURS = 48;
export const SUPPORT_CONTEXT_MAX_MESSAGES = 100;

export function supportContextWindow(now = Date.now(), hours = SUPPORT_CONTEXT_HOURS) {
  const end = typeof now === "function" ? now() : now;
  if (![48,72].includes(hours) || !Number.isFinite(end)) throw new Error("SUPPORT_WINDOW_INVALID");
  return { hours, startAt: new Date(end - hours * 3600000).toISOString(), endAt: new Date(end).toISOString() };
}

export function selectSupportWindow(messages, { window = supportContextWindow(), hasMore = false } = {}) {
  const start = Date.parse(window.startAt), end = Date.parse(window.endAt);
  if (![48,72].includes(window.hours) || !Number.isFinite(start) || !Number.isFinite(end) || end - start !== window.hours * 3600000) throw new Error("SUPPORT_WINDOW_INVALID");
  if (!Array.isArray(messages) || messages.some(m=>typeof m?.sentAt!=="string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(m.sentAt))) throw new Error("MESSAGING_MESSAGE_TIME_INVALID");
  const ordered = orderMessages(messages);
  const startTime=BigInt(start)*1000000n,endTime=BigInt(end)*1000000n;
  if (ordered.length > SUPPORT_CONTEXT_MAX_MESSAGES) throw new Error("SUPPORT_WINDOW_TOO_LARGE");
  if (ordered.some(message => messageTime(message) > endTime)) throw new Error("SUPPORT_MESSAGE_FUTURE");
  // The verified API exposes only its latest p_take (max 100), without a
  // captured pagination cursor. Do not claim the entire requested window if that bounded read ends
  // inside the requested window and the provider reports additional history.
  if (hasMore !== false && (!ordered.length || messageTime(ordered[0]) > startTime)) throw new Error("SUPPORT_WINDOW_INCOMPLETE");
  return { window, messages: ordered.filter(message => messageTime(message) >= startTime) };
}
