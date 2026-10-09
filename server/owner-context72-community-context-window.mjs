import { supportContextWindow } from './owner-context72-support-context-window.mjs';
import { communityFailure } from './broadcast-community-policy.mjs';

/** This model view never replaces the complete safety/STOP/contact snapshot. */
export function communityGenerationContext(messages, now = Date.now(), { required = true } = {}) {
  const window = supportContextWindow(now,72), start = Date.parse(window.startAt), end = Date.parse(window.endAt);
  if (!Array.isArray(messages) || messages.some(m => !Number.isFinite(m?.at) || m.at > end)) throw communityFailure('COMMUNITY_CONTEXT_INVALID',409);
  const recent = messages.filter(m => m.at >= start);
  if (required && !recent.length) throw communityFailure('COMMUNITY_RECENT_ACTIVITY_REQUIRED',409);
  return { messages: recent, hours: 72 };
}
