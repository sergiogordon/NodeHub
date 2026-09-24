import { ProviderError } from './provider-http.mjs';
import { assertMessagingConversations } from './schemas.mjs';

export const MESSAGE_INBOX_ROUTE = '/api/licenses/messaging/inbox';
export const INBOX_PAGE_SIZE = 100;
export const INBOX_WINDOW_MS = 7 * 86400000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
const preciseTime = value => {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
  return match && Number.isFinite(Date.parse(value)) ? `${match[1]}.${(match[2] ?? '').padEnd(6, '0')}Z` : null;
};
const fail = (code = 'MESSAGE_INBOX_QUERY_INVALID', status = 400) => { throw new ProviderError(code, status); };

export function parseInboxQuery(params, now = Date.now()) {
  const allowed = new Set(['before', 'beforeId', 'cutoff', 'asOf', 'older']);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) fail();
  const asOf = params.get('asOf') ?? new Date(now).toISOString();
  if (!iso(asOf)) fail();
  const cutoff = params.get('cutoff') ?? new Date(Date.parse(asOf) - INBOX_WINDOW_MS).toISOString();
  const older = params.get('older') === '1';
  const before = params.get('before');
  const beforeId = params.get('beforeId');
  if (!iso(asOf) || !iso(cutoff) || Date.parse(asOf) > now + 60000 || Date.parse(asOf) - Date.parse(cutoff) !== INBOX_WINDOW_MS || (params.has('older') && !older)) fail();
  if ((before === null) !== (beforeId === null) || (before !== null && (!preciseTime(before) || !ID.test(beforeId) || Date.parse(before) > Date.parse(asOf)))) fail();
  return { asOf, cutoff, older, before: before ? preciseTime(before) : null, beforeId };
}

export function inboxProviderPath(query) {
  // PostgREST applies projection, time filtering and keyset pagination to this
  // table-valued RPC. Values are strictly validated before URL construction.
  return '/rest/v1/rpc/messaging_conversations_list?select=id,licenseId,licenseAlias,unoUserId,lastMessageAt,lastMessageBody,lastMessageSenderUserId,unreadCount,isArchived'
    + `&limit=${INBOX_PAGE_SIZE + 1}&order=lastMessageAt.desc.nullslast,id.desc`
    + `&lastMessageAt=${query.older ? 'lt' : 'gte'}.${query.cutoff}&lastMessageAt=lte.${query.asOf}`
    + (query.before ? `&or=(lastMessageAt.lt.${query.before},and(lastMessageAt.eq.${query.before},id.lt.${query.beforeId}))` : '');
}

export function projectInboxPage(rows, query, subjectId) {
  try { assertMessagingConversations(rows); } catch { fail('MESSAGE_INBOX_RESPONSE_INVALID', 502); }
  if (rows.length > INBOX_PAGE_SIZE + 1) fail('MESSAGE_INBOX_PAGINATION_UNSUPPORTED', 502);
  let previous = query.before ? { lastMessageAt: query.before, id: query.beforeId } : null;
  const seen = new Set();
  for (const row of rows) {
    const time = preciseTime(row.lastMessageAt);
    if (subjectId !== undefined && row.unoUserId !== subjectId) fail('MESSAGE_INBOX_SUBJECT_UNVERIFIED', 502);
    if (!Number.isSafeInteger(row.unreadCount) || row.unreadCount < 0) fail('MESSAGE_INBOX_RESPONSE_INVALID', 502);
    if (!ID.test(row.id ?? '') || !ID.test(row.licenseId ?? '') || !time || time > preciseTime(query.asOf)
      || (query.older ? time >= preciseTime(query.cutoff) : time < preciseTime(query.cutoff)) || seen.has(row.id)
      || (previous && (time > preciseTime(previous.lastMessageAt) || (time === preciseTime(previous.lastMessageAt) && row.id >= previous.id)))) fail('MESSAGE_INBOX_PAGINATION_INVALID', 502);
    seen.add(row.id); previous = row;
  }
  const items = rows.slice(0, INBOX_PAGE_SIZE).map(row => ({
    conversationId: row.id, licenseId: row.licenseId, alias: row.licenseAlias?.slice(0, 160) ?? null,
    latestActivityAt: preciseTime(row.lastMessageAt), preview: row.lastMessageBody?.slice(0, 240) ?? '',
    latestFrom: row.lastMessageSenderUserId ? row.lastMessageSenderUserId === subjectId ? 'you' : 'ulo' : 'unknown',
    unreadCount: row.unreadCount ?? 0, isArchived: row.isArchived === true,
  }));
  const last = items.at(-1);
  return { items, asOf: query.asOf, cutoff: query.cutoff, older: query.older,
    next: rows.length > INBOX_PAGE_SIZE ? { before: last.latestActivityAt, beforeId: last.conversationId } : null };
}

export async function readInboxPage(request, session, query) {
  if (typeof session?.subjectId !== 'string' || !session.subjectId) fail('MESSAGE_INBOX_SUBJECT_UNVERIFIED', 503);
  const rows = await request(inboxProviderPath(query), { method: 'POST', accessToken: session.accessToken, body: {} });
  return projectInboxPage(rows, query, session.subjectId);
}

export function fixtureInboxPage(rows, session, query) {
  const matches = rows.filter(row => row.lastMessageAt && (query.older ? Date.parse(row.lastMessageAt) < Date.parse(query.cutoff) : Date.parse(row.lastMessageAt) >= Date.parse(query.cutoff)) && Date.parse(row.lastMessageAt) <= Date.parse(query.asOf))
    .sort((a, b) => preciseTime(b.lastMessageAt).localeCompare(preciseTime(a.lastMessageAt)) || (a.id < b.id ? 1 : -1))
    .filter(row => !query.before || preciseTime(row.lastMessageAt) < preciseTime(query.before) || (preciseTime(row.lastMessageAt) === preciseTime(query.before) && row.id < query.beforeId));
  return projectInboxPage(matches.slice(0, INBOX_PAGE_SIZE + 1).map(row => ({ ...row, unoUserId: row.unoUserId ?? session.subjectId })), query, session.subjectId);
}
