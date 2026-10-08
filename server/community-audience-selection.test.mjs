import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessagingBroadcast } from './license-broadcast.mjs';
import { ProviderError } from './provider-http.mjs';

const session = { subjectId: 'selection-owner' };
const identity = (id, extra = {}) => ({ id, alias: `Node ${id}`, isBound: true, isLeased: true, ...extra });
const eligible = id => [{ isEligible: true, reason: 'OK', activeLeaseId: 'lease-' + id,
  unoUserId: session.subjectId, uloUserId: 'ulo-' + id, unoOptedIn: true, uloOptedIn: true }];
function harness(rows, eligibility = eligible) {
  const state = { rows, optedIn: true, identityReads: 0, checked: [], now: 0 };
  const service = createMessagingBroadcast({
    sessions: { requireSession: async () => session }, now: () => state.now += 60001,
    readMessagingOptIn: async () => state.optedIn,
    readLicenseIdentities: async () => { state.identityReads++; return state.rows; },
    readMessagingEligibility: async (_session, id) => { state.checked.push(id); return eligibility(id); },
  });
  return { state, service };
}

// Independent contract oracle: complete stable ordering used before the
// optimization, followed by the cursor/page rule. Not the bounded algorithm.
function expectedPage(rows, cursor = null) {
  const seen = new Set();
  const candidates = rows.filter(row => {
    if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id)) return false;
    seen.add(row.id);
    return row.isBound === true && row.isLeased === true;
  }).sort((a, b) => a.id.localeCompare(b.id));
  const remaining = candidates.filter(row => cursor === null || row.id.localeCompare(cursor) > 0);
  const page = remaining.slice(0, 4);
  return { total: candidates.length, ids: page.map(row => row.id),
    nextCursor: remaining.length > page.length ? page.at(-1).id : null };
}

test('community pages preserve the complete owner total and first/middle/final cursors at the observed 3,346-license scale', async () => {
  const rows = Array.from({ length: 3346 }, (_, i) => identity(`license-${String(i).padStart(6, '0')}`)).reverse();
  const { state, service } = harness(rows);
  for (const cursor of [null, 'license-001672', 'license-003342', 'license-003345', 'zzzz']) {
    const expected = expectedPage(rows, cursor);
    state.checked = [];
    const page = await service.communityAudience({}, cursor);
    assert.equal(page.total, 3346);
    assert.equal(page.checked, expected.ids.length);
    assert.equal(page.unresolved, 0);
    assert.equal(page.nextCursor, expected.nextCursor);
    assert.deepEqual(page.recipients.map(row => row.licenseId), expected.ids);
    assert.deepEqual(state.checked, expected.ids, 'only the selected page gets fresh eligibility reads');
  }
  assert.equal(state.identityReads, 5, 'every page gets current complete membership');
});

test('community selection agrees with full stable locale ordering across shuffled catalogs and changing cursors', async () => {
  let seed = 19;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0);
  for (let run = 0; run < 40; run++) {
    const rows = Array.from({ length: 40 }, (_, i) => identity(`${i % 2 ? 'Node' : 'node'}-${i}`, {
      isBound: random() % 5 !== 0, isLeased: random() % 4 !== 0,
    }));
    rows.push(identity('node-0', { isBound: false }), null, { id: '' });
    for (let i = rows.length - 1; i > 0; i--) { const j = random() % (i + 1); [rows[i], rows[j]] = [rows[j], rows[i]]; }
    const { state, service } = harness(rows);
    let cursor = null;
    do {
      const expected = expectedPage(rows, cursor);
      state.checked = [];
      const page = await service.communityAudienceForSession(session, cursor);
      assert.equal(page.total, expected.total);
      assert.equal(page.nextCursor, expected.nextCursor);
      assert.deepEqual(page.recipients.map(row => row.licenseId), expected.ids);
      assert.deepEqual(state.checked, expected.ids);
      cursor = page.nextCursor;
    } while (cursor !== null);
  }
});

test('stable collation ties and duplicate first-occurrence rules remain unchanged', async () => {
  const rows = [identity('license-0', { isBound: false }), identity('license-0'),
    identity('é'), identity('e\u0301'), identity('E'), identity('e'), identity('a'), identity('A')];
  const { service } = harness(rows);
  const result = await service.communityAudience({});
  const expected = expectedPage(rows);
  assert.equal(result.total, 6);
  assert.equal(result.nextCursor, expected.nextCursor);
  assert.deepEqual(result.recipients.map(row => row.licenseId), expected.ids);
  const ties = await harness([identity('é'), identity('e\u0301')]).service.communityAudience({});
  assert.deepEqual(ties.recipients.map(row => row.licenseId), ['é', 'e\u0301']);
});

test('selected aliases retain sanitation and truncation', async () => {
  const rows = [identity('a', { alias: '  hello\nworld\t ' }), identity('b', { alias: 'x\u0000bad' }),
    identity('c', { alias: 'x'.repeat(130) }), identity('d', { alias: null })];
  const page = await harness(rows).service.communityAudience({});
  assert.deepEqual(page.recipients.map(row => row.alias), ['hello world', null, 'x'.repeat(120), null]);
});

test('page classification retains opt-outs, unresolved reads and one representative per ULO', async () => {
  const { service } = harness(['a', 'b', 'c', 'd', 'e'].map(id => identity(id)), id => {
    if (id === 'd') throw new ProviderError('PROVIDER_TIMEOUT', 504);
    if (id === 'c') return [{ ...eligible(id)[0], uloOptedIn: false, reason: 'THEIR_OPT_IN_REQUIRED' }];
    return [{ ...eligible(id)[0], uloUserId: 'same-ulo' }];
  });
  const page = await service.communityAudience({});
  assert.equal(page.total, 5);
  assert.equal(page.checked, 4);
  assert.equal(page.unresolved, 1);
  assert.equal(page.nextCursor, 'd');
  assert.deepEqual(page.recipients.map(row => row.licenseId), ['a']);
  assert.deepEqual(page.excluded.map(row => row.reason), ['DUPLICATE_ULO', 'THEIR_OPT_IN_REQUIRED']);
});

test('fresh page reads observe changed membership and opt-out; foreign subjects still abort', async () => {
  const { state, service } = harness(['a', 'b', 'c', 'd', 'e'].map(id => identity(id)));
  assert.deepEqual((await service.communityAudience({})).recipients.map(row => row.licenseId), ['a', 'b', 'c', 'd']);
  state.rows = [identity('e'), identity('f')];
  assert.deepEqual((await service.communityAudience({})).recipients.map(row => row.licenseId), ['e', 'f']);
  state.optedIn = false;
  await assert.rejects(service.communityAudience({}), { code: 'MY_OPT_IN_REQUIRED' });
  assert.equal(state.identityReads, 2);
  await assert.rejects(harness([identity('a')], id => [{ ...eligible(id)[0], unoUserId: 'foreign-owner' }]).service.communityAudience({}), { code: 'UPSTREAM_SUBJECT_MISMATCH', status: 401 });
});

test('invalid community cursors cannot trigger provider reads', async () => {
  const { state, service } = harness([identity('a')]);
  for (const cursor of ['', {}, 'a b', 'x'.repeat(161)]) {
    await assert.rejects(service.communityAudience({}, cursor), { code: 'COMMUNITY_CURSOR_INVALID', status: 400 });
    await assert.rejects(service.communityAudienceForSession(session, cursor), { code: 'COMMUNITY_CURSOR_INVALID', status: 400 });
  }
  assert.equal(state.identityReads, 0);
  assert.deepEqual(state.checked, []);
});
