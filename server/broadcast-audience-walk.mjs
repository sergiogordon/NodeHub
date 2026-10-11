import { createHash, randomBytes } from 'node:crypto';
import { ProviderError } from './provider-http.mjs';

const ID = /^[A-Za-z0-9_-]{43}$/;
const CURSOR = /^([A-Za-z0-9_-]{43}):(0|[1-9][0-9]{0,4})$/;
const fail = (code, status = 409) => new ProviderError(`MESSAGING_BROADCAST_${code}`, status);
const hash = value => createHash('sha256').update(value).digest('hex');
const WALK_MS = 30 * 60000, REVIEW_MS = 5 * 60000, MAX_LICENSES = 10000;

/** Walks are reads only, bounded per invocation and bound to one durable session. */
export function createBroadcastAudienceWalk({ store, sessionProof, currentSession, readOptIn, readIdentities, candidates, readPage, resolve, limit, now, pageSize }) {
  function scope(session) {
    const proof = sessionProof(session);
    if (!session.tenantId || !session.subjectId || !ID.test(proof?.id ?? '')) throw fail('SESSION_REQUIRED', 401);
    return { tenantId: session.tenantId, subjectId: session.subjectId, sessionHash: hash(proof.id) };
  }
  async function inventory(session) {
    if (await readOptIn(session) !== true) throw new ProviderError('MY_OPT_IN_REQUIRED', 409);
    const rows = await readIdentities(session);
    if (!Array.isArray(rows)) throw fail('SOURCE_INVALID', 502);
    const checked = candidates(rows);
    if (checked.length > MAX_LICENSES) throw fail('AUDIENCE_CAPACITY', 422);
    return { candidates: checked, fingerprint: hash(JSON.stringify(checked)) };
  }
  async function assertCurrent(context, session, expected) {
    const fresh = await currentSession(context);
    if (fresh !== session || scope(fresh).sessionHash !== expected.sessionHash) throw new ProviderError('SIGN_IN_REQUIRED', 401);
  }
  async function results(owner, record) {
    const pages = await store.pages(owner, record.value.id, record.value.offset);
    let offset = 0;
    const classified = [];
    for (const page of pages) {
      if (page.offset !== offset || !Array.isArray(page.results) || page.results.length > pageSize || page.results.length === 0) throw fail('RESOLUTION_INVALID', 503);
      classified.push(...page.results); offset += page.results.length;
    }
    if (offset !== record.value.offset) throw fail('RESOLUTION_INVALID', 503);
    return classified;
  }
  async function output(context, session, owner, record) {
    const classified = await results(owner, record);
    await assertCurrent(context, session, owner);
    const resolved = await resolve(context, record.value.audience, null, { session, classified, total: record.value.total });
    return { ...resolved, resolutionId: record.value.id,
      nextCursor: record.value.offset < record.value.total ? `${record.value.id}:${record.value.offset}` : null };
  }
  async function read(context, audience, cursor) {
    const session = await currentSession(context), owner = scope(session);
    let record, expectedOffset;
    if (cursor !== null) {
      const match = typeof cursor === 'string' && CURSOR.exec(cursor);
      if (!match) throw fail('CURSOR_INVALID', 400);
      expectedOffset = Number(match[2]);
      record = await store.read(owner, match[1]);
      if (record.value.audience !== audience || expectedOffset > record.value.offset) throw fail('CURSOR_INVALID', 400);
    } else {
      limit(session);
      expectedOffset = 0;
    }
    const actual = await inventory(session);
    if (record && (record.value.fingerprint !== actual.fingerprint || record.value.total !== actual.candidates.length)) throw fail('AUDIENCE_CHANGED');
    if (!record) record = await store.create(owner, { id: randomBytes(32).toString('base64url'), audience, fingerprint: actual.fingerprint,
      total: actual.candidates.length, offset: 0, expiresAt: now() + WALK_MS, completedAt: null });
    await assertCurrent(context, session, owner);
    // Replay is read-only: a lost response never skips or repeats a provider page.
    if (expectedOffset < record.value.offset || record.value.offset === record.value.total) return output(context, session, owner, record);
    record = await store.claim(record);
    const offset = record.value.offset;
    const classified = await readPage(session, actual.candidates.slice(offset, offset + pageSize));
    await assertCurrent(context, session, owner);
    const nextOffset = offset + classified.length;
    record = await store.save(owner, record, offset, classified, { ...record.value, offset: nextOffset,
      completedAt: nextOffset === record.value.total ? now() : null });
    return output(context, session, owner, record);
  }
  async function review(context, audience, id) {
    if (!ID.test(id ?? '')) throw fail('RESOLUTION_INVALID', 400);
    const session = await currentSession(context), owner = scope(session);
    limit(session);
    const record = await store.read(owner, id);
    if (record.value.audience !== audience || record.value.offset !== record.value.total) throw fail('PARTIAL_AUDIENCE');
    // Fresh ownership, account consent and inventory are checked again. Individual
    // eligibility is the displayed completed snapshot, never a second 3k-RPC request.
    if (record.value.total > 0 && (!Number.isFinite(record.value.completedAt) || now() - record.value.completedAt > REVIEW_MS)) throw fail('RESOLUTION_EXPIRED');
    const actual = await inventory(session);
    if (actual.fingerprint !== record.value.fingerprint) throw fail('AUDIENCE_CHANGED');
    return output(context, session, owner, record);
  }
  return Object.freeze({ read, review });
}
