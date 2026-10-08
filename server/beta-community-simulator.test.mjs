import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommunityAction, initialCommunityState } from './beta-community-simulator.mjs';

const NOW = Date.UTC(2026, 9, 8, 12);
const step = (state, command, now = NOW) => applyCommunityAction(state, command, now);
const planned = () => step(initialCommunityState(), { action: 'plan' });
const approved = () => step(planned(), { action: 'review', draftId: 'synthetic-draft-1', decision: 'approve' });
const throwsCode = (fn, code, status = 409) => assert.throws(fn, error => error.code === code && error.status === status);

test('planning creates exactly two trusted drafts and records four different protections', () => {
  const state = planned();
  assert.equal(state.drafts.length, 2);
  assert.deepEqual(state.plan.map(item => item.reason), ['READY', 'READY', 'MUTED', 'SUPPORT_HOLD', 'COOLDOWN', 'STOP_REQUEST']);
  assert.ok(state.drafts.every(draft => draft.status === 'review' && draft.body.startsWith('Synthetic test message:')));
  assert.deepEqual(step(state, { action: 'plan' }).drafts, state.drafts);
});

test('state never mutates input and survives JSON persistence', () => {
  const state = initialCommunityState();
  const snapshot = JSON.stringify(state);
  const next = step(state, { action: 'plan' });
  assert.equal(JSON.stringify(state), snapshot);
  assert.deepEqual(step(JSON.parse(JSON.stringify(next)), { action: 'plan' }), step(next, { action: 'plan' }));
});

test('delivery requires owner approval; rejection is final for that draft', () => {
  throwsCode(() => step(planned(), { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' }), 'BETA_COMMUNITY_DELIVERY_CONFLICT');
  const state = step(planned(), { action: 'review', draftId: 'synthetic-draft-1', decision: 'reject' });
  throwsCode(() => step(state, { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' }), 'BETA_COMMUNITY_DELIVERY_CONFLICT');
  throwsCode(() => step(state, { action: 'review', draftId: 'synthetic-draft-1', decision: 'approve' }), 'BETA_COMMUNITY_REVIEW_CONFLICT');
  assert.equal(state.receipts.length, 0);
});

test('successful delivery is local, idempotent and applies recipient cooldown', () => {
  const command = { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' };
  const state = step(approved(), command);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0].mode, 'synthetic');
  assert.equal(state.recipients[0].lastContactAt, NOW);
  assert.deepEqual(step(state, command, NOW + 1000), state);
  const replanned = step(state, { action: 'plan' });
  assert.equal(replanned.plan[0].reason, 'COOLDOWN');
  assert.equal(replanned.drafts.length, 2);
  const advanced = step(replanned, { action: 'advance_time', hours: 72 });
  const after = step(advanced, { action: 'plan' });
  assert.equal(after.plan[0].reason, 'READY');
  assert.equal(after.plan[4].reason, 'READY');
});

for (const control of ['muted', 'supportHold']) {
  test(`${control} is rechecked after approval immediately before delivery`, () => {
    const state = step(approved(), { action: 'protection', recipientId: 'synthetic-welcome', control, enabled: true });
    throwsCode(() => step(state, { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' }), 'BETA_COMMUNITY_RECIPIENT_SUPPRESSED');
    assert.equal(state.receipts.length, 0);
    const released = step(state, { action: 'protection', recipientId: 'synthetic-welcome', control, enabled: false });
    assert.equal(step(released, { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' }).receipts.length, 1);
  });
}

test('muted after planning blocks approval, while rejection remains available', () => {
  const state = step(planned(), { action: 'protection', recipientId: 'synthetic-welcome', control: 'muted', enabled: true });
  throwsCode(() => step(state, { action: 'review', draftId: 'synthetic-draft-1', decision: 'approve' }), 'BETA_COMMUNITY_RECIPIENT_SUPPRESSED');
  assert.equal(step(state, { action: 'review', draftId: 'synthetic-draft-1', decision: 'reject' }).drafts[0].status, 'rejected');
});

test('unknown delivery outcome creates sticky hold with no retry or duplicate receipt', () => {
  const state = step(approved(), { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'unknown' });
  assert.equal(state.receipts.length, 0);
  for (const outcome of ['delivered', 'failed', 'unknown']) throwsCode(() => step(state, { action: 'delivery', draftId: 'synthetic-draft-1', outcome }), 'BETA_COMMUNITY_DELIVERY_CONFLICT');
  const next = step(step(state, { action: 'advance_time', hours: 72 }), { action: 'plan' });
  assert.equal(next.plan[0].reason, 'UNKNOWN_DELIVERY_HOLD');
});

test('known failed simulation has no receipt and can be retried once successfully', () => {
  const state = step(approved(), { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'failed' });
  assert.equal(state.receipts.length, 0);
  assert.equal(step(state, { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' }).receipts.length, 1);
});

test('stop requests cannot be cleared through protection controls', () => {
  throwsCode(() => step(initialCommunityState(), { action: 'protection', recipientId: 'synthetic-stop', control: 'muted', enabled: false }), 'BETA_COMMUNITY_STOP_STICKY');
});

test('bounded commands reject arbitrary recipients, text, destinations, clocks and prototype action names', () => {
  const commands = [
    { action: 'plan', recipientId: 'customer' }, { action: 'review', draftId: 'synthetic-draft-1', decision: 'approve', body: 'custom' },
    { action: 'protection', recipientId: 'customer', control: 'muted', enabled: false },
    { action: 'protection', recipientId: 'synthetic-muted', control: 'providerAllowed', enabled: true },
    { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'sent' },
    { action: '__proto__' }, { action: 'constructor' }, { action: 'reset', customerId: 'customer' },
  ];
  for (const command of commands) throwsCode(() => step(planned(), command), 'BETA_COMMUNITY_INVALID', 400);
  throwsCode(() => step(initialCommunityState(), { action: 'advance_time', hours: 1000 }), 'BETA_COMMUNITY_CLOCK_LIMIT');
  let state = step(initialCommunityState(), { action: 'advance_time', hours: 72 });
  state = step(state, { action: 'advance_time', hours: 72 });
  throwsCode(() => step(state, { action: 'advance_time', hours: 72 }), 'BETA_COMMUNITY_CLOCK_LIMIT');
});

test('corrupted persisted state cannot inject content or duplicate receipts', () => {
  const state = approved();
  state.drafts[0].body = 'injected content';
  throwsCode(() => step(state, { action: 'plan' }), 'BETA_COMMUNITY_STATE_INVALID');
  const delivered = step(approved(), { action: 'delivery', draftId: 'synthetic-draft-1', outcome: 'delivered' });
  delivered.receipts.push({ ...delivered.receipts[0] });
  throwsCode(() => step(delivered, { action: 'plan' }), 'BETA_COMMUNITY_STATE_INVALID');
});

test('draft accumulation is bounded and reset affects only synthetic state', () => {
  let state = initialCommunityState();
  for (let i = 0; i < 12; i++) {
    state = step(state, { action: 'plan' });
    for (const draft of state.drafts.filter(d => d.status === 'review')) state = step(state, { action: 'review', draftId: draft.id, decision: 'reject' });
  }
  assert.equal(state.drafts.length, 24);
  throwsCode(() => step(state, { action: 'plan' }), 'BETA_COMMUNITY_DRAFT_LIMIT');
  assert.deepEqual(step(state, { action: 'reset' }), initialCommunityState());
});

test('invalid clocks fail closed', () => {
  for (const now of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER]) throwsCode(() => step(initialCommunityState(), { action: 'plan' }, now), 'BETA_COMMUNITY_INVALID', 400);
});
