import { orderMessages } from "./message-context.mjs";

export const SUPPORT_CONTEXT_HOURS = 48;
export const SUPPORT_CONTEXT_MAX_MESSAGES = 100;

export function supportContextWindow(now = Date.now()) {
  const end = typeof now === "function" ? now() : now;
  if (!Number.isFinite(end)) throw new Error("SUPPORT_WINDOW_INVALID");
  return { hours: SUPPORT_CONTEXT_HOURS, startAt: new Date(end - SUPPORT_CONTEXT_HOURS * 3600000).toISOString(), endAt: new Date(end).toISOString() };
}

export function selectSupportWindow(messages, { window = supportContextWindow(), hasMore = false } = {}) {
  const start = Date.parse(window.startAt), end = Date.parse(window.endAt);
  if (window.hours !== 48 || !Number.isFinite(start) || !Number.isFinite(end) || end - start !== 48 * 3600000) throw new Error("SUPPORT_WINDOW_INVALID");
  const ordered = orderMessages(messages);
  if (ordered.length > SUPPORT_CONTEXT_MAX_MESSAGES) throw new Error("SUPPORT_WINDOW_TOO_LARGE");
  if (ordered.some(message => Date.parse(message.sentAt) > end)) throw new Error("SUPPORT_MESSAGE_FUTURE");
  // The verified API exposes only its latest p_take (max 100), without a
  // captured pagination cursor. Do not claim all 48h if that bounded read ends
  // inside the requested window and the provider reports additional history.
  if (hasMore !== false && (!ordered.length || Date.parse(ordered[0].sentAt) > start)) throw new Error("SUPPORT_WINDOW_INCOMPLETE");
  return { window, messages: ordered.filter(message => Date.parse(message.sentAt) >= start) };
}
