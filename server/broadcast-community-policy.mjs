import { validateCommunityBroadcast } from './community-broadcast-template.mjs';
export const COMMUNITY_ROUTE = '/api/licenses/messaging/broadcast/community';
export const COMMUNITY_KNOWLEDGE_VERSION = 'community-help-v1';
export const COMMUNITY_TEMPLATES = Object.freeze({
  welcome: 'Welcome! If you need help getting your node set up, reply here and we can work through it together.',
  check_in: 'How is your node setup going? If anything is getting in the way, you can reply here for help.',
  useful_followup: 'If you still need help with your node, reply here with what you are seeing. I will leave you some space after this check-in.',
});
export const COMMUNITY_TONES = Object.freeze({
  neutral: COMMUNITY_TEMPLATES,
  warm: Object.freeze({
    welcome: 'Welcome! I am glad you are here. If you need help setting up your node, reply here and we can work through it together.',
    check_in: 'I hope your node setup is going well. If anything is getting in the way, reply here and I will help you work through it.',
    useful_followup: 'If you still need a hand with your node, reply here with what you are seeing. I will give you space after this check-in.',
  }),
  concise: Object.freeze({
    welcome: 'Welcome! Need help setting up your node? Reply here with your question.',
    check_in: 'Need help with your node setup? Reply here with what is getting in the way.',
    useful_followup: 'Still need help with your node? Reply here with what you are seeing. I will pause check-ins after this message.',
  }),
});
export const communityTemplates = policy => COMMUNITY_TONES[policy.tone ?? 'neutral'];
export const COMMUNITY_DEFAULTS = Object.freeze({ tone: 'neutral', broadcast: null, enabled: false, paused: false, timezone: 'UTC', weekdays: [1, 3, 5], quietStart: '22:00', quietEnd: '08:00',
  cadenceDays: 7, followupDays: 7, secondPauseDays: 30, sharedCooldownHours: 72, perRecipientWeek: 1,
  dailyLimit: 5, cumulativeLimit: 20, inferenceDailyMicroUsd: 0, inferenceCumulativeMicroUsd: 0, knowledgeVersion: COMMUNITY_KNOWLEDGE_VERSION });
export const communityFailure = (code, status = 400) => Object.assign(new Error(code), { code, status });
export const communityId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
export function validateCommunityPolicy(raw) {
  // Older clients may omit newly added controls; extra fields still fail closed.
  if (raw && !Array.isArray(raw) && !Object.hasOwn(raw, 'broadcast')) raw = {...raw, broadcast:null};
  if (raw && !Array.isArray(raw) && !Object.hasOwn(raw, 'tone')) raw = {...raw, tone:'neutral'};
  if (!raw || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== Object.keys(COMMUNITY_DEFAULTS).sort().join(',')
    || typeof raw.tone !== 'string' || !Object.hasOwn(COMMUNITY_TONES, raw.tone) || typeof raw.enabled !== 'boolean' || typeof raw.paused !== 'boolean' || typeof raw.timezone !== 'string' || raw.timezone.length > 80
    || !Array.isArray(raw.weekdays) || !raw.weekdays.length || raw.weekdays.length > 7 || new Set(raw.weekdays).size !== raw.weekdays.length || raw.weekdays.some(v => !integer(v, 0, 6))
    || !TIME.test(raw.quietStart) || !TIME.test(raw.quietEnd) || raw.quietStart === raw.quietEnd
    || !integer(raw.cadenceDays, 1, 90) || !integer(raw.followupDays, 7, 90) || !integer(raw.secondPauseDays, 30, 365)
    || !integer(raw.sharedCooldownHours, 24, 720) || !integer(raw.perRecipientWeek, 1, 3) || !integer(raw.dailyLimit, 1, 25) || !integer(raw.cumulativeLimit, 1, 100)
    || !integer(raw.inferenceDailyMicroUsd, 0, 1_000_000) || !integer(raw.inferenceCumulativeMicroUsd, 0, 10_000_000)
    || raw.knowledgeVersion !== COMMUNITY_KNOWLEDGE_VERSION) throw communityFailure('COMMUNITY_POLICY_INVALID');
  try { new Intl.DateTimeFormat('en-US', { timeZone: raw.timezone }).format(0); } catch { throw communityFailure('COMMUNITY_TIMEZONE_INVALID'); }
  return {...structuredClone(raw), broadcast:validateCommunityBroadcast(raw.broadcast)};
}
// Clamp old saved timing without mutating storage or authorizing outreach.
export function effectiveCommunityPolicy(raw) {
  return validateCommunityPolicy({...raw, tone:raw.tone ?? 'neutral',
    followupDays:Math.max(7, raw.followupDays), secondPauseDays:Math.max(30, raw.secondPauseDays)});
}
export function communityLocalTime(now, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
  const dayKey = `${parts.year}-${parts.month}-${parts.day}`;
  return { dayKey, weekday: new Date(`${dayKey}T12:00:00Z`).getUTCDay(), time: `${parts.hour}:${parts.minute}` };
}
export function communitySchedule(policy, now) {
  const local = communityLocalTime(now, policy.timezone);
  const quiet = policy.quietStart < policy.quietEnd ? local.time >= policy.quietStart && local.time < policy.quietEnd : local.time >= policy.quietStart || local.time < policy.quietEnd;
  return { ...local, reason: quiet ? 'QUIET_HOURS' : !policy.weekdays.includes(local.weekday) ? 'OUTSIDE_SCHEDULE' : null };
}
const DAY = 86400000;
// Bare STOP is a command only when it stands alone. Operational support text
// such as "my node won't stop restarting" must remain a support question.
const STOP = /^(?:please\s+)?(?:stop(?:\s+(?:messaging|contacting))?|unsubscribe)(?:\s+(?:please|now|me|us))?[\s.!]*$|\b(?:stop (?:messaging|contacting) (?:me|us)|stop sending (?:(?:me|us) )?(?:messages|notifications|check[ -]ins)|unsubscribe me|do not (?:message|contact)|don['’]?t (?:message|contact)|leave me alone|no more messages)\b/i;
const ACK = /^(?:ok(?:ay)?|thanks|thank you|got it|understood|noted|great|perfect)[\s.!\u{1F44D}\u{1F64F}]*$/iu;
export function communityEligibility({ policy, contact = {}, messages, supportOpen, providerAllowed, now, observedAt, enrolledAt, historyComplete = true }) {
  const suppress = (reason, nextEligibleAt = null) => ({ state: 'suppressed', reason, category: null, nextEligibleAt });
  if (!policy.enabled) return suppress('COMMUNITY_DISABLED');
  if (policy.paused) return suppress('OWNER_PAUSED');
  // A stop anywhere in the bounded history is sticky when observed by service.
  if (contact.muted || communityStopRequested(messages)) return suppress('RECIPIENT_MUTED');
  if (!providerAllowed) return suppress('PROVIDER_RESTRICTED');
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 5 * 60000) return suppress('EVIDENCE_STALE');
  if (!historyComplete) return suppress('HISTORY_INCOMPLETE');
  if (supportOpen !== false) return suppress(supportOpen === true ? 'OPEN_SUPPORT_ISSUE' : 'SUPPORT_STATE_UNKNOWN');
  const schedule = communitySchedule(policy, now);
  if (schedule.reason) return suppress(schedule.reason);
  const last = messages.at(-1);
  const lastOutgoing = messages.findLast(m => m.isMine);
  const lastIncoming = messages.findLast(m => !m.isMine);
  if ((contact.lastIncomingAt ?? 0) > (lastIncoming?.at ?? 0)) return suppress('INBOUND_ON_ANOTHER_LICENSE');
  const contactAt = Math.max(contact.lastContactAt ?? 0, lastOutgoing?.at ?? 0);
  if (contactAt && now < contactAt + policy.sharedCooldownHours * 3600000) return suppress('SHARED_CONTACT_COOLDOWN', contactAt + policy.sharedCooldownHours * 3600000);
  if (last && !last.isMine && !ACK.test(last.body)) return suppress('INBOUND_NEEDS_SUPPORT');
  if (contact.pending) return suppress('REVIEW_ALREADY_PENDING');
  if ((contact.weekCount ?? 0) >= policy.perRecipientWeek) return suppress('RECIPIENT_WEEK_LIMIT');
  if (lastOutgoing && (!lastIncoming || lastOutgoing.at >= lastIncoming.at)) {
    const streak = messages.filter(m => m.isMine && (!lastIncoming || m.at > lastIncoming.at)).length;
    if (streak >= 2 || contact.followupAfter === lastOutgoing.id) {
      const until = lastOutgoing.at + Math.max(30, Number.isSafeInteger(policy.secondPauseDays) ? policy.secondPauseDays : 30) * DAY;
      return suppress(now < until ? 'SECOND_NONRESPONSE_PAUSE' : 'WAITING_FOR_REPLY', until > now ? until : null);
    }
    const until = lastOutgoing.at + Math.max(7, Number.isSafeInteger(policy.followupDays) ? policy.followupDays : 7) * DAY;
    if (now < until) return suppress('FIRST_NONRESPONSE_COOLDOWN', until);
    return { state: 'review', category: 'useful_followup', reason: 'ONE_USEFUL_FOLLOWUP', nextEligibleAt: null };
  }
  if (!messages.length) {
    // Existing quiet threads must not be relabeled as new enrollments.
    if (!Number.isFinite(enrolledAt) || enrolledAt > now || now - enrolledAt > 7 * DAY) return suppress('NO_FRESH_WELCOME_REASON');
    return { state: 'review', category: 'welcome', reason: 'RECENT_ENROLLMENT', nextEligibleAt: null };
  }
  if (!lastIncoming) return suppress('NO_MEANINGFUL_REASON');
  const until = Math.max(contactAt, lastIncoming.at) + policy.cadenceDays * DAY;
  if (now < until) return suppress('ENGAGED_RECIPIENT_COOLDOWN', until);
  return { state: 'review', category: 'check_in', reason: 'HELP_AFTER_PREVIOUS_ENGAGEMENT', nextEligibleAt: null };
}
export const communityStopRequested = messages => messages.some(m => !m.isMine && STOP.test(m.body.trim()));
