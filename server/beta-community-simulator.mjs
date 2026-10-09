import { ProviderError } from './provider-http.mjs';

const HOUR = 3_600_000;
const COOLDOWN = 72 * HOUR;
const TEMPLATE = 'Synthetic test message: welcome to the NodeHub beta exercise. This receipt stays in your isolated test workspace.';
const PEOPLE = Object.freeze([
  { id: 'synthetic-welcome', label: 'Synthetic new enrollee', muted: false, supportHold: false, stopRequested: false, fixtureCooldown: false },
  { id: 'synthetic-engaged', label: 'Synthetic engaged member', muted: false, supportHold: false, stopRequested: false, fixtureCooldown: false },
  { id: 'synthetic-muted', label: 'Synthetic muted member', muted: true, supportHold: false, stopRequested: false, fixtureCooldown: false },
  { id: 'synthetic-support', label: 'Synthetic support case', muted: false, supportHold: true, stopRequested: false, fixtureCooldown: false },
  { id: 'synthetic-cooldown', label: 'Synthetic recent contact', muted: false, supportHold: false, stopRequested: false, fixtureCooldown: true },
  { id: 'synthetic-stop', label: 'Synthetic stop request', muted: true, supportHold: false, stopRequested: true, fixtureCooldown: false },
]);
const STATUSES = ['review', 'approved', 'rejected', 'delivered', 'failed', 'unknown'];
const REASONS = ['READY', 'MUTED', 'STOP_REQUEST', 'SUPPORT_HOLD', 'COOLDOWN', 'REVIEW_PENDING', 'UNKNOWN_DELIVERY_HOLD'];
const fail = (code = 'BETA_COMMUNITY_INVALID', status = 400) => { throw new ProviderError(code, status); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const nullableTime = value => value === null || timestamp(value);

export function initialCommunityState() {
  return { mode: 'synthetic', initializedAt: null, clockOffsetMs: 0, lastActionAt: null, nextDraft: 1,
    recipients: PEOPLE.map(person => ({ ...person, lastContactAt: null })), drafts: [], receipts: [], plan: [] };
}

function validateState(state) {
  if (!exact(state, ['mode', 'initializedAt', 'clockOffsetMs', 'lastActionAt', 'nextDraft', 'recipients', 'drafts', 'receipts', 'plan'])
    || state.mode !== 'synthetic' || !nullableTime(state.initializedAt) || !nullableTime(state.lastActionAt)
    || !Number.isSafeInteger(state.clockOffsetMs) || state.clockOffsetMs < 0 || state.clockOffsetMs > 7 * 24 * HOUR
    || !Number.isInteger(state.nextDraft) || state.nextDraft < 1 || state.nextDraft > 25
    || !Array.isArray(state.recipients) || state.recipients.length !== PEOPLE.length
    || !Array.isArray(state.drafts) || state.drafts.length > 24 || !Array.isArray(state.receipts) || state.receipts.length > 24
    || !Array.isArray(state.plan) || state.plan.length > PEOPLE.length) fail('BETA_COMMUNITY_STATE_INVALID', 409);
  for (const [index, person] of state.recipients.entries()) {
    const fixed = PEOPLE[index];
    if (!exact(person, ['id', 'label', 'muted', 'supportHold', 'stopRequested', 'fixtureCooldown', 'lastContactAt'])
      || person.id !== fixed.id || person.label !== fixed.label || person.stopRequested !== fixed.stopRequested
      || person.fixtureCooldown !== fixed.fixtureCooldown || typeof person.muted !== 'boolean' || typeof person.supportHold !== 'boolean'
      || !nullableTime(person.lastContactAt) || (person.stopRequested && !person.muted)) fail('BETA_COMMUNITY_STATE_INVALID', 409);
  }
  const ids = new Set();
  for (const draft of state.drafts) {
    if (!exact(draft, ['id', 'recipientId', 'body', 'status', 'createdAt']) || !/^synthetic-draft-(?:[1-9]|1[0-9]|2[0-4])$/.test(draft.id)
      || ids.has(draft.id) || !PEOPLE.some(p => p.id === draft.recipientId) || draft.body !== TEMPLATE
      || !STATUSES.includes(draft.status) || !timestamp(draft.createdAt)) fail('BETA_COMMUNITY_STATE_INVALID', 409);
    ids.add(draft.id);
  }
  if (state.nextDraft !== state.drafts.length + 1 || state.drafts.some((draft, index) => draft.id !== `synthetic-draft-${index + 1}`)) fail('BETA_COMMUNITY_STATE_INVALID', 409);
  const receiptIds = new Set();
  for (const receipt of state.receipts) {
    const draft = state.drafts.find(d => d.id === receipt.draftId);
    if (!exact(receipt, ['id', 'draftId', 'recipientId', 'at', 'mode']) || !draft || draft.status !== 'delivered'
      || receipt.id !== `local-receipt-${draft.id}` || receipt.recipientId !== draft.recipientId || receipt.mode !== 'synthetic'
      || !timestamp(receipt.at) || receiptIds.has(receipt.id)) fail('BETA_COMMUNITY_STATE_INVALID', 409);
    receiptIds.add(receipt.id);
  }
  if (state.drafts.filter(d => d.status === 'delivered').length !== state.receipts.length) fail('BETA_COMMUNITY_STATE_INVALID', 409);
  const planIds = new Set();
  for (const item of state.plan) {
    if (!exact(item, ['recipientId', 'reason', 'nextEligibleAt']) || !PEOPLE.some(p => p.id === item.recipientId)
      || planIds.has(item.recipientId) || !REASONS.includes(item.reason) || !nullableTime(item.nextEligibleAt)) fail('BETA_COMMUNITY_STATE_INVALID', 409);
    planIds.add(item.recipientId);
  }
}

function eligibility(state, person, now, ignoreDraftId = null) {
  if (person.stopRequested) return { reason: 'STOP_REQUEST', nextEligibleAt: null };
  if (person.muted) return { reason: 'MUTED', nextEligibleAt: null };
  if (person.supportHold) return { reason: 'SUPPORT_HOLD', nextEligibleAt: null };
  const active = state.drafts.find(d => d.recipientId === person.id && d.id !== ignoreDraftId && ['review', 'approved', 'failed', 'unknown'].includes(d.status));
  if (active) return { reason: active.status === 'unknown' ? 'UNKNOWN_DELIVERY_HOLD' : 'REVIEW_PENDING', nextEligibleAt: null };
  const until = person.lastContactAt !== null ? person.lastContactAt + COOLDOWN : person.fixtureCooldown ? state.initializedAt + COOLDOWN : null;
  if (until !== null && now < until) return { reason: 'COOLDOWN', nextEligibleAt: until };
  return { reason: 'READY', nextEligibleAt: null };
}

// Pure local simulation. No inference, provider clients, queues, cron or network calls.
export function applyCommunityAction(input, command, nowMs) {
  validateState(input);
  if (!timestamp(nowMs) || !object(command) || typeof command.action !== 'string') fail();
  const shapes = { plan: ['action'], review: ['action', 'draftId', 'decision'], delivery: ['action', 'draftId', 'outcome'],
    protection: ['action', 'recipientId', 'control', 'enabled'], advance_time: ['action', 'hours'], reset: ['action'] };
  if (!Object.hasOwn(shapes, command.action) || !exact(command, shapes[command.action])) fail();
  if (command.action === 'reset') return initialCommunityState();
  const state = structuredClone(input);
  state.initializedAt ??= nowMs;
  const now = Math.max(state.lastActionAt ?? 0, nowMs + state.clockOffsetMs);
  if (!timestamp(now)) fail();
  if (command.action === 'advance_time') {
    if (command.hours !== 72 || state.clockOffsetMs + COOLDOWN > 7 * 24 * HOUR) fail('BETA_COMMUNITY_CLOCK_LIMIT', 409);
    state.clockOffsetMs += COOLDOWN;
  } else if (command.action === 'protection') {
    const person = state.recipients.find(p => p.id === command.recipientId);
    if (!person || !['muted', 'supportHold'].includes(command.control) || typeof command.enabled !== 'boolean') fail();
    if (person.stopRequested && command.control === 'muted' && !command.enabled) fail('BETA_COMMUNITY_STOP_STICKY', 409);
    person[command.control] = command.enabled;
  } else if (command.action === 'plan') {
    const candidates = state.recipients.map(person => ({ recipientId: person.id, ...eligibility(state, person, now) }));
    if (state.drafts.length + candidates.filter(item => item.reason === 'READY').length > 24) fail('BETA_COMMUNITY_DRAFT_LIMIT', 409);
    state.plan = candidates;
    for (const candidate of candidates.filter(item => item.reason === 'READY')) {
      state.drafts.push({ id: `synthetic-draft-${state.nextDraft++}`, recipientId: candidate.recipientId, body: TEMPLATE, status: 'review', createdAt: now });
    }
  } else {
    const draft = state.drafts.find(d => d.id === command.draftId);
    if (!draft) fail();
    if (command.action === 'review') {
      if (!['approve', 'reject'].includes(command.decision)) fail();
      if (draft.status !== 'review') fail('BETA_COMMUNITY_REVIEW_CONFLICT', 409);
      if (command.decision === 'approve' && eligibility(state, state.recipients.find(p => p.id === draft.recipientId), now, draft.id).reason !== 'READY') fail('BETA_COMMUNITY_RECIPIENT_SUPPRESSED', 409);
      draft.status = command.decision === 'approve' ? 'approved' : 'rejected';
    } else {
      if (!['delivered', 'failed', 'unknown'].includes(command.outcome)) fail();
      if (draft.status === 'delivered' && command.outcome === 'delivered') return structuredClone(input);
      if (!['approved', 'failed'].includes(draft.status)) fail('BETA_COMMUNITY_DELIVERY_CONFLICT', 409);
      const person = state.recipients.find(p => p.id === draft.recipientId);
      if (eligibility(state, person, now, draft.id).reason !== 'READY') fail('BETA_COMMUNITY_RECIPIENT_SUPPRESSED', 409);
      draft.status = command.outcome;
      if (command.outcome === 'delivered') {
        person.lastContactAt = now;
        state.receipts.push({ id: `local-receipt-${draft.id}`, draftId: draft.id, recipientId: person.id, at: now, mode: 'synthetic' });
      }
    }
  }
  state.lastActionAt = command.action === 'advance_time' ? now + COOLDOWN : now;
  validateState(state);
  return state;
}
