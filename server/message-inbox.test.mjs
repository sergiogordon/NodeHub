import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { parseInboxQuery, inboxProviderPath, projectInboxPage, fixtureInboxPage, readInboxPage, INBOX_WINDOW_MS } from './message-inbox.mjs';
import { createProviderHttp } from './provider-http.mjs';
import { createLiveData } from './live-data.mjs';

const NOW = Date.parse('2026-09-22T12:00:00.000Z');
const query = parseInboxQuery(new URLSearchParams(), NOW);
const row = (id, time = NOW - 1000, extra = {}) => ({ id, licenseId: `license-${id}`, licenseAlias: 'Operator', unoUserId: 'uno', lastMessageAt: new Date(time).toISOString(), lastMessageBody: 'hello', lastMessageSenderUserId: 'ulo', unreadCount: 0, isArchived: false, ...extra });

test('seven-day window includes read and archived threads, excludes older/future activity', () => {
  const rows = [row('today'), row('boundary', NOW - INBOX_WINDOW_MS, { isArchived: true }), row('old', NOW - INBOX_WINDOW_MS - 1), row('future', NOW + 1)];
  const recent = fixtureInboxPage(rows, { subjectId: 'uno' }, query);
  assert.deepEqual(recent.items.map(item => item.conversationId), ['today', 'boundary']);
  assert.equal(recent.items[1].isArchived, true);
  assert.deepEqual(fixtureInboxPage(rows, {}, { ...query, older: true }).items.map(item => item.conversationId), ['old']);
});

test('keyset pages handle tied timestamps without losing or repeating threads', () => {
  const rows = Array.from({ length: 205 }, (_, i) => row(`c${String(i).padStart(3, '0')}`));
  const first = fixtureInboxPage(rows, {}, query);
  assert.equal(first.items.length, 100);
  const second = fixtureInboxPage(rows, {}, { ...query, ...first.next });
  const third = fixtureInboxPage(rows, {}, { ...query, ...second.next });
  assert.equal(third.items.length, 5); assert.equal(third.next, null);
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map(item => item.conversationId)).size, 205);
  assert.match(inboxProviderPath({ ...query, ...first.next }), /or=\(lastMessageAt.lt/);
});

test('rejects invalid query parameters and ignored pagination instead of claiming complete coverage', () => {
  for (const qs of ['asOf=nope', 'older=0', 'cutoff=2026-09-01T00:00:00.000Z', 'beforeId=x', 'before=nope&beforeId=x', 'asOf=2026-09-22T12:00:00.000Z&asOf=2026-09-22T12:00:00.000Z', 'limit=10000']) assert.throws(() => parseInboxQuery(new URLSearchParams(qs), NOW), /MESSAGE_INBOX_QUERY_INVALID/);
  assert.throws(() => projectInboxPage(Array.from({ length: 102 }, (_, i) => row(`c${i}`)), query, 'uno'), /PAGINATION_UNSUPPORTED/);
  assert.throws(() => projectInboxPage([row('a'), row('a')], query, 'uno'), /PAGINATION_INVALID/);
  assert.throws(() => projectInboxPage([row('old', NOW - INBOX_WINDOW_MS - 1)], query, 'uno'), /PAGINATION_INVALID/);
  assert.throws(() => projectInboxPage([row('a'), row('z')], query, 'uno'), /PAGINATION_INVALID/);
});

test('bounded provider projection replaces the oversized all-history request', async () => {
  let calls = 0;
  const request = createProviderHttp({ maxBytes: 2048, fetchImpl: async (url, init) => {
    calls++;
    const parsed = new URL(url);
    assert.equal(init.headers.authorization, 'Bearer private-session');
    assert.equal(init.body, '{}');
    if (!parsed.searchParams.has('limit')) return new Response(' '.repeat(3000));
    assert.equal(parsed.searchParams.get('limit'), '101');
    assert.equal(parsed.searchParams.get('order'), 'lastMessageAt.desc.nullslast,id.desc');
    assert.match(parsed.searchParams.get('select'), /unoUserId/);
    assert.deepEqual(parsed.searchParams.getAll('lastMessageAt'), [`gte.${query.cutoff}`, `lte.${query.asOf}`]);
    return Response.json([row('c')]);
  } });
  await assert.rejects(request('/rest/v1/rpc/messaging_conversations_list', { accessToken: 'private-session', body: {}, method: 'POST' }), /PROVIDER_RESPONSE_TOO_LARGE/);
  const result = await readInboxPage(request, { accessToken: 'private-session', subjectId: 'uno' }, query);
  assert.equal(result.items.length, 1); assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(result), /private-session|lastMessageSenderUserId/);
});

const bundle = await build({ stdin: { contents: "export { createInboxResource } from './src/lib/message-inbox';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react', 'react/jsx-runtime'], logLevel: 'silent' });
const compiled = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { createInboxResource } = compiled.exports;
const response = data => Response.json({ version: 1, route: '/api/licenses/messaging/inbox', state: 'ok', data, sources: [{ id: 'messaging.conversations', state: 'ok' }] });
const item = id => ({ conversationId: id, licenseId: `license-${id}`, latestActivityAt: new Date(NOW - 1000).toISOString(), preview: 'Hello', latestFrom: 'ulo', alias: null, unreadCount: 0, isArchived: false });
const page = (items, next = null, older = false) => ({ items, next, older, asOf: query.asOf, cutoff: query.cutoff });

test('automatically walks recent pages, publishes early, deduplicates requests, caches and defers older pages', async () => {
  const urls = []; let clock = NOW; let release;
  const gate = new Promise(resolve => { release = resolve; });
  const resource = createInboxResource(async url => {
    urls.push(url);
    if (url.includes('older=1')) return response(page([item('old')], null, true));
    if (url.includes('before=')) { await gate; return response(page([item('b')])); }
    return response(page([item('a')], { before: item('a').latestActivityAt, beforeId: 'a' }));
  }, () => clock);
  const pending = resource.load();
  assert.equal(resource.load(), pending);
  while (urls.length < 2) await new Promise(resolve => setImmediate(resolve));
  assert.equal(resource.snapshot().items.length, 1); assert.equal(resource.snapshot().loading, true);
  release(); await pending;
  assert.equal(resource.snapshot().items.length, 2); assert.equal(resource.snapshot().complete, true);
  await resource.load(); assert.equal(urls.length, 2);
  await resource.load(true); assert.equal(urls.length, 3); assert.equal(resource.snapshot().hasOlder, false);
  clock += 30001; await resource.load(); assert.equal(urls.length, 5);
});

test('partial failures retain visible rows and do not claim seven-day completeness', async () => {
  let calls = 0;
  const resource = createInboxResource(async () => ++calls === 1 ? response(page([item('a')], { before: item('a').latestActivityAt, beforeId: 'a' })) : Response.json({ error: { code: 'PROVIDER_TIMEOUT' } }, { status: 504 }));
  await resource.load(); assert.equal(resource.snapshot().items.length, 1); assert.equal(resource.snapshot().complete, false); assert.ok(resource.snapshot().error);
});

test('refresh failure keeps cached rows but reports incomplete; unauthorized clears them', async () => {
  let code = 0;
  const resource = createInboxResource(async () => code ? Response.json({ error: { code: 'ERROR' } }, { status: code }) : response(page([item('a')])));
  await resource.load(); code = 502; await resource.load(false, true);
  assert.equal(resource.snapshot().items.length, 1); assert.equal(resource.snapshot().complete, false);
  code = 401; await resource.load(); assert.equal(resource.snapshot().items.length, 0); assert.equal(resource.snapshot().unauthorized, true);
});

test('separate accounts do not reuse rows and clearing pending reads cannot resurrect data', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const first = createInboxResource(async () => { await gate; return response(page([item('private')])); });
  const second = createInboxResource(async () => response(page([])));
  const pending = first.load(); first.clear(); release(); await pending; await second.load();
  assert.equal(first.snapshot().items.length, 0); assert.equal(second.snapshot().items.length, 0);
});

test('historical conversation reads bind both license and subject and never enable sending to a replacement lease', async () => {
  const record = { conversation: { id: 'thread', leaseId: 'previous', licenseId: 'license', unoUserId: 'uno', uloUserId: 'ulo' }, messages: [], isArchived: true };
  const calls = [];
  const live = createLiveData({ request: async (path) => {
    calls.push(path);
    if (path.endsWith('messaging_conversation_get')) return record;
    if (path.endsWith('messaging_get_eligibility')) return [];
    if (path.includes('eligibility')) return [];
    throw new Error(path);
  } });
  const target = await live.readOwnedMessagingTarget({ subjectId: 'uno' }, { licenseId: 'license', conversationId: 'thread' });
  assert.equal(target.eligibility.isEligible, false); assert.equal(target.eligibility.reason, 'HISTORICAL_CONVERSATION');
  await live.readMessagingConversation({ subjectId: 'uno' }, target);
  assert.equal(calls.length, 2);
  await assert.rejects(live.readOwnedMessagingTarget({ subjectId: 'other' }, { licenseId: 'license', conversationId: 'thread' }), /UPSTREAM_SUBJECT_MISMATCH/);
  await assert.rejects(live.readOwnedMessagingTarget({ subjectId: 'uno' }, { licenseId: 'other', conversationId: 'thread' }), /MESSAGING_LICENSE_MISMATCH/);
});

test('pagination preserves PostgreSQL microseconds instead of skipping the remainder of a millisecond', () => {
  const rows = Array.from({ length: 101 }, (_, i) => row(`c${i}`, NOW - 1000, { lastMessageAt: `2026-09-22T11:59:59.${String(100999 - i).padStart(6, '0')}+00:00` }));
  const first = projectInboxPage(rows, query, 'uno');
  assert.equal(first.next.before, '2026-09-22T11:59:59.100900Z');
  const selection = parseInboxQuery(new URLSearchParams({ asOf: query.asOf, cutoff: query.cutoff, ...first.next }), NOW);
  assert.equal(projectInboxPage([rows[100]], selection, 'uno').items.length, 1);
  assert.match(inboxProviderPath(selection), /100900Z/);
});

test('live details without licenseId bind through a subject-checked summary and fail closed otherwise', async () => {
  const record = { conversation: { id: 'thread', leaseId: 'previous', unoUserId: 'uno', uloUserId: 'ulo' }, messages: [] };
  const session = { subjectId: 'uno', accessToken: 'session-token' };
  let summary = [{ id: 'thread', licenseId: 'license', unoUserId: 'uno' }];
  const listCalls = [];
  const live = createLiveData({ request: async (path, init) => {
    if (path.endsWith('messaging_conversation_get')) return record;
    if (path.includes('messaging_conversations_list?')) {
      listCalls.push({ path, init });
      return summary;
    }
    if (path.includes('eligibility')) return [];
    throw new Error(path);
  } });
  const target = await live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' });
  assert.equal(target.licenseId, 'license');
  assert.equal(target.eligibility.isEligible, false);
  assert.equal(target.eligibility.reason, 'HISTORICAL_CONVERSATION');
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].init.accessToken, 'session-token');
  assert.deepEqual(listCalls[0].init.body, {});
  assert.match(listCalls[0].path, /\/rest\/v1\/rpc\/messaging_conversations_list\?select=id,licenseId,unoUserId&limit=2&id=eq\.thread$/);
  assert.doesNotMatch(listCalls[0].path, /licenseId=eq/);

  summary = [{ id: 'thread', licenseId: 'license', unoUserId: 'other' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'UPSTREAM_SUBJECT_MISMATCH', status: 401 });
  summary = [{ id: 'thread', licenseId: 'license' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'UPSTREAM_SUBJECT_MISMATCH', status: 401 });
  summary = [{ id: 'thread', licenseId: 'other', unoUserId: 'uno' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'MESSAGING_LICENSE_MISMATCH', status: 502 });
  summary = [{ id: 'thread', unoUserId: 'uno' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'MESSAGING_LICENSE_UNVERIFIED', status: 503 });
  summary = [];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'MESSAGING_LICENSE_UNVERIFIED', status: 503 });
  summary = [{ id: 'thread', licenseId: 'license', unoUserId: 'uno' }, { id: 'thread', licenseId: 'license', unoUserId: 'uno' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'MESSAGING_LICENSE_UNVERIFIED', status: 503 });
  summary = [{ id: 'other', licenseId: 'license', unoUserId: 'uno' }];
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId: 'license', conversationId: 'thread' }), { code: 'MESSAGING_CONVERSATION_MISMATCH', status: 502 });
});

test('an unsafe conversation id is not interpolated into the summary filter', async () => {
  let listCalls = 0;
  const live = createLiveData({ request: async path => {
    if (path.endsWith('messaging_conversation_get')) return { conversation: { id: 'bad id', leaseId: 'previous', unoUserId: 'uno', uloUserId: 'ulo' }, messages: [] };
    if (path.includes('messaging_conversations_list')) { listCalls += 1; return []; }
    throw new Error(path);
  } });
  await assert.rejects(live.readOwnedMessagingTarget({ subjectId: 'uno', accessToken: 'session-token' }, { licenseId: 'license', conversationId: 'bad id' }), { code: 'MESSAGING_LICENSE_UNVERIFIED', status: 503 });
  assert.equal(listCalls, 0);
});

test('unread discovery returns newest threads first without an id cursor', async () => {
  const paths = [];
  const unread = [
    {
      id: 'conversation-aa',
      licenseId: 'license-old-id',
      licenseAlias: null,
      lastMessageAt: new Date(NOW).toISOString(),
      unreadCount: 2,
      isArchived: false,
    },
    {
      id: 'conversation-zz',
      licenseId: 'license-high-id',
      licenseAlias: null,
      lastMessageAt: new Date(NOW - 60_000).toISOString(),
      unreadCount: 1,
      isArchived: false,
    },
  ];
  const live = createLiveData({ request: async path => {
    paths.push(path);
    return unread;
  } });
  const page = await live.readUnreadMessagingConversationPage({ accessToken: 'test-token' });
  assert.equal(page.candidates.length, 2);
  assert.equal(page.candidates[0].conversationId, 'conversation-aa');
  assert.match(paths[0], /unreadCount=gt\.0&order=lastMessageAt\.desc&limit=25/);
  const ignoredLimit = createLiveData({ request: async () => Array.from({ length: 26 }, (_, index) => ({
    id: `conversation-${index}`,
    licenseId: `license-${index}`,
    licenseAlias: null,
    lastMessageAt: new Date(NOW - index * 1000).toISOString(),
    unreadCount: 1,
    isArchived: false,
  })) });
  await assert.rejects(ignoredLimit.readUnreadMessagingConversationPage({ accessToken: 'test-token' }), { code: 'MESSAGE_SCAN_PAGINATION_UNSUPPORTED' });
});

test('refresh keeps previous rows until the first page lands and then equals the fresh load', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  let fresh = false;
  const resource = createInboxResource(async url => {
    if (!fresh) return response(page([item('a'), item('gone')]));
    if (url.includes('before=')) return response(page([item('c')]));
    await gate; return response(page([item('a'), item('b')], { before: item('b').latestActivityAt, beforeId: 'b' }));
  });
  await resource.load(); assert.deepEqual(resource.snapshot().items.map(row => row.conversationId).sort(), ['a', 'gone']);
  fresh = true; const pending = resource.load(false, true);
  assert.equal(resource.snapshot().items.length, 2); assert.equal(resource.snapshot().loadedCount, 0);
  release();
  await pending;
  assert.deepEqual(resource.snapshot().items.map(row => row.conversationId).sort(), ['a', 'b', 'c']);
  assert.equal(resource.snapshot().loadedCount, 3);
});
