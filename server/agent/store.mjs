/**
 * Durable agent state: conversations, the action ledger, usage and settings.
 *
 * Every read and write names the account and the owner subject, so a row of
 * another owner is indistinguishable from a missing one. State changes are
 * direct compare-and-set statements, never a hydrated snapshot.
 */
import { createHash } from "node:crypto";
import { deriveStorageKey, openString, parseStorageKey, sealString } from "../storage/cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "../storage/d1-rekey.mjs";
import { ProviderError } from "../provider-http.mjs";

const unavailable = () => new ProviderError("AGENT_STORAGE_UNAVAILABLE", 503);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const MAX_CONVERSATIONS = 50;

const conversationAad = row => `agent-conversation:v1:${digest([row.session_id, row.account_id, row.subject_id])}`;
const actionAad = row => `agent-action:v1:${digest([row.id, row.account_id, row.subject_id, row.session_id, row.kind, row.digest, row.created_at, row.expires_at])}`;

const actionView = (row, payload) => Object.freeze({
  id: row.id, sessionId: row.session_id, kind: row.kind, state: row.state, digest: row.digest, revision: Number(row.revision),
  createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), expiresAt: Number(row.expires_at), payload,
});

export function createD1AgentStore({ db, storageKey, now = () => Date.now() } = {}) {
  if (!db?.prepare) throw unavailable();
  const key = deriveStorageKey(parseStorageKey(storageKey), "agent-v1");
  const run = async (sql, ...values) => {
    const result = await db.prepare(sql).bind(...values).run();
    if (result?.success === false) throw unavailable();
    return result?.meta?.changes ?? 0;
  };

  const rekey = rekeyMethods(db, [
    createRekeyTarget({ db, name: "agent_conversations", table: "agent_conversations", key: () => key, columns: [{ name: "title", aad: conversationAad }] }),
    createRekeyTarget({ db, name: "agent_actions", table: "agent_actions", key: () => key, columns: [{ name: "payload", aad: actionAad }] }),
  ]);

  return Object.freeze({
    kind: "d1",
    ...rekey,
    async bindConversation({ sessionId, accountId, subjectId, title }) {
      const row = { session_id: sessionId, account_id: accountId, subject_id: subjectId };
      const at = now();
      const sealed = await sealString(await key, title, conversationAad(row));
      // A session id is bound once. A second owner can never take it over.
      await run("INSERT INTO agent_conversations (session_id, account_id, subject_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (session_id) DO NOTHING", sessionId, accountId, subjectId, sealed, at, at);
      const bound = await this.getConversation({ sessionId, accountId, subjectId });
      if (!bound) throw new ProviderError("AGENT_SESSION_NOT_FOUND", 404);
      return bound;
    },
    async getConversation({ sessionId, accountId, subjectId, includeEnded = false }) {
      const row = await db.prepare(`SELECT session_id, created_at, updated_at FROM agent_conversations WHERE session_id = ? AND account_id = ? AND subject_id = ?${includeEnded ? "" : " AND archived_at IS NULL"}`).bind(sessionId, accountId, subjectId).first();
      return row ? Object.freeze({ sessionId: row.session_id, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) }) : null;
    },
    async touchConversation({ sessionId, accountId, subjectId }) {
      return run("UPDATE agent_conversations SET updated_at = ? WHERE session_id = ? AND account_id = ? AND subject_id = ? AND archived_at IS NULL", now(), sessionId, accountId, subjectId);
    },
    async archiveConversation({ sessionId, accountId, subjectId }) {
      const at = now();
      const ended = (await run("UPDATE agent_conversations SET archived_at = ? WHERE session_id = ? AND account_id = ? AND subject_id = ? AND archived_at IS NULL", at, sessionId, accountId, subjectId)) === 1;
      // Nothing left waiting in a conversation its owner ended. State is not part of the seal.
      if (ended) await run("UPDATE agent_actions SET state = 'rejected', revision = revision + 1, updated_at = ? WHERE session_id = ? AND account_id = ? AND subject_id = ? AND state IN ('prepared', 'approved')", at, sessionId, accountId, subjectId);
      return ended;
    },
    async listConversations({ accountId, subjectId, limit = 20 }) {
      const { results = [] } = await db.prepare("SELECT session_id, account_id, subject_id, title, created_at, updated_at FROM agent_conversations WHERE account_id = ? AND subject_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT ?").bind(accountId, subjectId, Math.min(limit, MAX_CONVERSATIONS)).all();
      return Promise.all(results.map(async row => ({
        sessionId: row.session_id, updatedAt: Number(row.updated_at), createdAt: Number(row.created_at),
        title: await openString(await key, row.title, conversationAad(row)),
      })));
    },

    async insertAction({ id, accountId, subjectId, sessionId, kind, digest: actionDigest, payload, expiresAt, openLimit, hourlyLimit }) {
      const at = now();
      const row = { id, account_id: accountId, subject_id: subjectId, session_id: sessionId, kind, digest: actionDigest, created_at: at, expires_at: expiresAt };
      const sealed = await sealString(await key, JSON.stringify(payload), actionAad(row));
      // The limits are part of the insert, so concurrent prepares cannot pass them together.
      const changes = await run(`INSERT INTO agent_actions (id, account_id, subject_id, session_id, kind, state, digest, payload, revision, created_at, updated_at, expires_at)
        SELECT ?, ?, ?, ?, ?, 'prepared', ?, ?, 1, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM agent_actions WHERE account_id = ? AND state IN ('prepared', 'approved') AND expires_at > ?) < ?
          AND (SELECT COUNT(*) FROM agent_actions WHERE account_id = ? AND created_at > ?) < ?`,
      id, accountId, subjectId, sessionId, kind, actionDigest, sealed, at, at, expiresAt, accountId, at, openLimit, accountId, at - 3600000, hourlyLimit);
      if (changes !== 1) throw new ProviderError("AGENT_ACTION_LIMIT", 429);
      return this.getAction({ id, accountId, subjectId });
    },
    async getAction({ id, accountId, subjectId }) {
      const row = await db.prepare("SELECT * FROM agent_actions WHERE id = ? AND account_id = ? AND subject_id = ?").bind(id, accountId, subjectId).first();
      return row ? actionView(row, JSON.parse(await openString(await key, row.payload, actionAad(row)))) : null;
    },
    /** Actions that did, or may have, sent something since `since`. */
    async listSentActions({ accountId, subjectId, since }) {
      const { results = [] } = await db.prepare("SELECT * FROM agent_actions WHERE account_id = ? AND subject_id = ? AND state IN ('executing', 'verified', 'unconfirmed') AND updated_at > ? ORDER BY updated_at DESC LIMIT 100").bind(accountId, subjectId, since).all();
      return Promise.all(results.map(async row => actionView(row, JSON.parse(await openString(await key, row.payload, actionAad(row))))));
    },
    async countOpenActions({ accountId, subjectId }) {
      return Number((await db.prepare("SELECT COUNT(*) AS n FROM agent_actions WHERE account_id = ? AND subject_id = ? AND state = 'prepared' AND expires_at > ?").bind(accountId, subjectId, now()).first())?.n ?? 0);
    },
    /** Compare-and-set on state and revision. Returns the new action, or null if another writer won. */
    async transitionAction(action, { accountId, subjectId, state, payload = action.payload }) {
      const row = { id: action.id, account_id: accountId, subject_id: subjectId, session_id: action.sessionId, kind: action.kind, digest: action.digest, created_at: action.createdAt, expires_at: action.expiresAt };
      const sealed = await sealString(await key, JSON.stringify(payload), actionAad(row));
      const changes = await run("UPDATE agent_actions SET state = ?, payload = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND account_id = ? AND subject_id = ? AND state = ? AND revision = ?",
        state, sealed, now(), action.id, accountId, subjectId, action.state, action.revision);
      return changes === 1 ? this.getAction({ id: action.id, accountId, subjectId }) : null;
    },

    /** Counts one turn, unless the day's cap is already reached. */
    async takeTurn({ accountId, day, limit }) {
      const changes = await run("INSERT INTO agent_usage (account_id, day, turns) VALUES (?, ?, 1) ON CONFLICT (account_id, day) DO UPDATE SET turns = turns + 1 WHERE turns < ?", accountId, day, limit);
      return changes === 1;
    },
    async usage({ accountId, day }) {
      const month = `${day.slice(0, 7)}-%`;
      const today = await db.prepare("SELECT turns FROM agent_usage WHERE account_id = ? AND day = ?").bind(accountId, day).first();
      const total = await db.prepare("SELECT COALESCE(SUM(cost_micros), 0) AS cost FROM agent_usage WHERE account_id = ? AND day LIKE ?").bind(accountId, month).first();
      return { turnsToday: Number(today?.turns ?? 0), monthCostMicros: Number(total?.cost ?? 0) };
    },
    async reportCost({ reportId, accountId, day, costMicros }) {
      const at = now();
      const results = await db.batch([
        db.prepare("INSERT INTO agent_usage (account_id, day, turns, cost_micros) SELECT ?, ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM agent_usage_reports WHERE report_id = ?) ON CONFLICT (account_id, day) DO UPDATE SET cost_micros = cost_micros + excluded.cost_micros").bind(accountId, day, costMicros, reportId),
        db.prepare("INSERT INTO agent_usage_reports (report_id, account_id, cost_micros, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (report_id) DO NOTHING").bind(reportId, accountId, costMicros, at),
      ]);
      if (results.some(result => result?.success === false)) throw unavailable();
    },
    async getModel({ accountId }) {
      return (await db.prepare("SELECT model FROM agent_settings WHERE account_id = ?").bind(accountId).first())?.model ?? null;
    },
    async setModel({ accountId, model }) {
      await run("INSERT INTO agent_settings (account_id, model, updated_at) VALUES (?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at", accountId, model, now());
    },
  });
}

/** Process-local store for fixture runs and unit tests. Same contract, nothing durable. */
export function createMemoryAgentStore({ now = () => Date.now() } = {}) {
  const conversations = new Map(), actions = new Map(), usage = new Map(), reports = new Set(), models = new Map();
  const owns = (row, { accountId, subjectId }) => row && row.accountId === accountId && row.subjectId === subjectId;
  const view = row => Object.freeze({ id: row.id, sessionId: row.sessionId, kind: row.kind, state: row.state, digest: row.digest, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt, expiresAt: row.expiresAt, payload: structuredClone(row.payload) });
  return Object.freeze({
    kind: "memory",
    async bindConversation({ sessionId, accountId, subjectId, title }) {
      if (!conversations.has(sessionId)) conversations.set(sessionId, { sessionId, accountId, subjectId, title, createdAt: now(), updatedAt: now(), archived: false });
      const bound = await this.getConversation({ sessionId, accountId, subjectId });
      if (!bound) throw new ProviderError("AGENT_SESSION_NOT_FOUND", 404);
      return bound;
    },
    async getConversation(scope) {
      const row = conversations.get(scope.sessionId);
      return owns(row, scope) && (scope.includeEnded || !row.archived) ? { sessionId: row.sessionId, createdAt: row.createdAt, updatedAt: row.updatedAt } : null;
    },
    async touchConversation(scope) { const row = conversations.get(scope.sessionId); if (!owns(row, scope) || row.archived) return 0; row.updatedAt = now(); return 1; },
    async archiveConversation(scope) { const row = conversations.get(scope.sessionId); if (!owns(row, scope) || row.archived) return false; row.archived = true; for (const action of actions.values()) if (action.sessionId === scope.sessionId && ["prepared", "approved"].includes(action.state)) Object.assign(action, { state: "rejected", revision: action.revision + 1 }); return true; },
    async listConversations({ accountId, subjectId, limit = 20 }) {
      return [...conversations.values()].filter(row => owns(row, { accountId, subjectId }) && !row.archived).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
        .map(({ sessionId, title, createdAt, updatedAt }) => ({ sessionId, title, createdAt, updatedAt }));
    },
    async insertAction({ id, accountId, subjectId, sessionId, kind, digest: actionDigest, payload, expiresAt, openLimit, hourlyLimit }) {
      const mine = [...actions.values()].filter(row => row.accountId === accountId);
      if (mine.filter(row => ["prepared", "approved"].includes(row.state) && row.expiresAt > now()).length >= openLimit || mine.filter(row => row.createdAt > now() - 3600000).length >= hourlyLimit) throw new ProviderError("AGENT_ACTION_LIMIT", 429);
      actions.set(id, { id, accountId, subjectId, sessionId, kind, state: "prepared", digest: actionDigest, payload: structuredClone(payload), revision: 1, createdAt: now(), updatedAt: now(), expiresAt });
      return view(actions.get(id));
    },
    async getAction(scope) { const row = actions.get(scope.id); return owns(row, scope) ? view(row) : null; },
    async listSentActions(scope) { return [...actions.values()].filter(row => owns(row, scope) && ["executing", "verified", "unconfirmed"].includes(row.state) && row.updatedAt > scope.since).map(view); },
    async countOpenActions(scope) { return [...actions.values()].filter(row => owns(row, scope) && row.state === "prepared" && row.expiresAt > now()).length; },
    async transitionAction(action, { accountId, subjectId, state, payload = action.payload }) {
      const row = actions.get(action.id);
      if (!owns(row, { accountId, subjectId }) || row.state !== action.state || row.revision !== action.revision) return null;
      Object.assign(row, { state, payload: structuredClone(payload), revision: row.revision + 1, updatedAt: now() });
      return view(row);
    },
    async takeTurn({ accountId, day, limit }) {
      const id = `${accountId}:${day}`, row = usage.get(id) ?? { turns: 0, cost: 0 };
      if (row.turns >= limit) return false;
      usage.set(id, { ...row, turns: row.turns + 1 });
      return true;
    },
    async usage({ accountId, day }) {
      let monthCostMicros = 0;
      for (const [id, row] of usage) if (id.startsWith(`${accountId}:${day.slice(0, 7)}`)) monthCostMicros += row.cost;
      return { turnsToday: usage.get(`${accountId}:${day}`)?.turns ?? 0, monthCostMicros };
    },
    async reportCost({ reportId, accountId, day, costMicros }) {
      if (reports.has(reportId)) return;
      reports.add(reportId);
      const id = `${accountId}:${day}`, row = usage.get(id) ?? { turns: 0, cost: 0 };
      usage.set(id, { ...row, cost: row.cost + costMicros });
    },
    async getModel({ accountId }) { return models.get(accountId) ?? null; },
    async setModel({ accountId, model }) { models.set(accountId, model); },
  });
}
