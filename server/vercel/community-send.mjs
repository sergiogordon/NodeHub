import { ProviderError, createProviderHttp } from "../provider-http.mjs";
import { communityDispatchGate } from "./community-guards.mjs";

export { communityDispatchGate };
import { openLibsqlD1 } from "../storage/libsql-d1.mjs";
import { createD1TenantDirectory } from "../storage/d1-tenant-store.mjs";
import { createD1WalletSessionStore } from "../storage/d1-session-store.mjs";
import { createD1AuthSecurityStore } from "../storage/d1-auth-security-store.mjs";
import { createWalletSessions } from "../wallet-session.mjs";
import { createLiveData } from "../live-data.mjs";
import {
  MESSAGING_COMMAND_CONTRACT,
  assertMessagingEligible,
  messageIds,
  normalizeMessageBody,
  sentMessageFromConversation,
} from "../license-messaging.mjs";
import {
  deliveredConversationIds,
  isMassRateLimit,
  postMassMessage,
  readMassConversations,
} from "../messaging-mass-send.mjs";
import { normalizeMessagingConversation } from "../schemas.mjs";
import { boundLeasedLicenseIdSet, normalizeMassMessageRecipientRow } from "../messaging-mass-recipients.mjs";
import { isMassOptInRefusal } from "../messaging-mass-send.mjs";

const DEFAULT_ORIGINS = ["https://manage.unetwork.io"];

function parseAllowedOrigins(env = process.env) {
  const raw = String(env?.UNETWORK_ALLOWED_ORIGINS ?? "").trim();
  if (!raw) return DEFAULT_ORIGINS;
  const parsed = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_ORIGINS;
}

/**
 * Open a Turso/libSQL D1-compatible database handle from environment variables.
 */
export async function openCommunityDb(env = process.env) {
  const url = env?.TURSO_DATABASE_URL;
  if (!url) {
    throw new ProviderError("COMMUNITY_DB_URL_MISSING", 503);
  }
  return openLibsqlD1({
    url,
    authToken: env?.TURSO_AUTH_TOKEN,
  });
}

/**
 * Open a step-safe Community Manager runtime with Turso DB, durable Unetwork
 * session broker, and liveData reader. Always call `close()` in `finally`.
 */
export async function openCommunityRuntime({
  env = process.env,
  fetchImpl = fetch,
  db: injectedDb = null,
  requestImpl = null,
  sessionsImpl = null,
  liveDataImpl = null,
} = {}) {
  const ownsDb = !injectedDb;
  const db = injectedDb ?? (await openCommunityDb(env));

  try {
    const request = requestImpl ?? createProviderHttp({ fetchImpl });
    let sessions = sessionsImpl;
    if (!sessions) {
      const storageKey = env?.NODEHUB_STORAGE_KEY;
      if (!storageKey) {
        throw new ProviderError("COMMUNITY_STORAGE_KEY_MISSING", 503);
      }
      const tenantDirectory = createD1TenantDirectory({ db, storageKey });
      const sessionStore = createD1WalletSessionStore({ db, storageKey });
      const authSecurityStore = createD1AuthSecurityStore({ db, storageKey });
      const auditLog = { record() {} };
      sessions = createWalletSessions({
        request,
        origins: parseAllowedOrigins(env),
        store: sessionStore,
        authSecurityStore,
        tenantDirectory,
        auditLog,
      });
    }

    const liveData = liveDataImpl ?? createLiveData({ request, sessions });

    return {
      db,
      request,
      sessions,
      liveData,
      async requireTenantSession(tenantId) {
        return sessions.requireTenantSession(tenantId);
      },
      close() {
        if (ownsDb) {
          try {
            db.close?.();
          } catch {
            // Ignore close errors during cleanup.
          }
        }
      },
    };
  } catch (error) {
    if (ownsDb) {
      try {
        db.close?.();
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    throw error;
  }
}

/**
 * Server-side recipient truth for a tenant: bound + leased licenses that the
 * provider lists as mass-message recipients, read fresh under the tenant's own
 * session. Requires the account-level messaging opt-in (fails closed).
 * @returns {Promise<Map<string, { leaseId: string, licenseId: string, conversationId: string|null, alias: string|null }>>}
 */
async function readTenantRecipientIndex(rt, session) {
  const optedIn = await rt.liveData.readMessagingOptIn(session);
  if (optedIn !== true) throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
  const [rows, identities] = await Promise.all([
    rt.liveData.readMassMessageRecipients(session),
    rt.liveData.readLicenseIdentities(session),
  ]);
  if (!Array.isArray(identities) || !Array.isArray(rows)) {
    throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 502);
  }
  const bound = boundLeasedLicenseIdSet(identities);
  const byLease = new Map();
  for (const row of rows) {
    const n = normalizeMassMessageRecipientRow(row);
    if (!n || !n.conversationId || !bound.has(n.licenseId) || byLease.has(n.leaseId)) continue;
    byLease.set(n.leaseId, n);
  }
  return byLease;
}

/**
 * Split client-supplied lease ids into those that belong to the tenant (and are
 * messageable) and those that do not. Never trusts the caller's ids.
 */
export async function resolveTenantRecipients({
  tenantId,
  leaseIds = [],
  env = process.env,
  runtime = null,
} = {}) {
  if (!tenantId) throw new ProviderError("TENANT_ID_REQUIRED", 400);
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));
  try {
    const session = await rt.requireTenantSession(tenantId);
    const index = await readTenantRecipientIndex(rt, session);
    const allowed = [];
    const rejected = [];
    for (const leaseId of leaseIds) {
      const row = index.get(leaseId);
      if (row) allowed.push(row);
      else rejected.push(leaseId);
    }
    return { allowed, rejected };
  } finally {
    if (ownsRuntime) rt.close();
  }
}

function orderConversationMessages(messages, subjectId) {
  if (!Array.isArray(messages)) return [];
  return [...messages]
    .map((m) => ({
      id: m.id,
      senderUserId: m.senderUserId,
      direction: m.senderUserId === subjectId ? "outbound" : "inbound",
      body: typeof m.body === "string" ? m.body : "",
      sentAt: typeof m.sentAt === "string" ? m.sentAt : null,
      readAt: typeof m.readAt === "string" ? m.readAt : null,
    }))
    .sort((a, b) => {
      const ta = a.sentAt ? Date.parse(a.sentAt) : 0;
      const tb = b.sentAt ? Date.parse(b.sentAt) : 0;
      if (ta !== tb) return ta - tb;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
}

/**
 * Fetch live license, telemetry (7d uptime & rewards), and conversation context
 * for a tenant + licenseId.
 */
export async function loadCommunityThreadContext({
  tenantId,
  licenseId,
  conversationId = null,
  env = process.env,
  runtime = null,
} = {}) {
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));
  try {
    const session = await rt.requireTenantSession(tenantId);
    const target = await rt.liveData.readOwnedMessagingTarget(session, {
      licenseId,
      ...(conversationId ? { conversationId } : {}),
    });
    const record = target.conversationId
      ? await rt.liveData.readMessagingConversation(session, {
          ...target,
          subjectId: session.subjectId,
        })
      : null;

    if (record) {
      normalizeMessagingConversation(record, {
        licenseId: target.licenseId,
        leaseId: target.leaseId,
        subjectId: session.subjectId,
      });
    }

    const metrics = await rt.liveData
      .readOwnedLicenseUloMetrics(session, { licenseId })
      .catch(() => null);

    const messages = orderConversationMessages(record?.messages ?? [], session.subjectId);
    const latestMessage = messages.at(-1) ?? null;

    return {
      tenantId,
      subjectId: session.subjectId,
      licenseId: target.licenseId,
      licenseAlias: target.alias ?? null,
      leaseId: target.leaseId,
      conversationId: target.conversationId ?? null,
      uloUserId: target.eligibility?.uloUserId ?? record?.conversation?.uloUserId ?? null,
      eligible: target.eligibility?.isEligible === true,
      eligibilityReason: target.eligibility?.reason ?? null,
      metrics,
      messages,
      latestMessageId: latestMessage?.id ?? null,
      latestMessageAt: latestMessage?.sentAt ?? null,
    };
  } finally {
    if (ownsRuntime) rt.close();
  }
}

/**
 * Load due ULOs for a check-in sweep, filtering out ULOs with open tickets
 * or recent check-in drafts (within `cooldownMs` or matching `slotKey`).
 */
export async function loadDueCheckinUlos({
  tenantId,
  slotKey,
  cooldownMs = 7 * 24 * 60 * 60 * 1000,
  limit = 100,
  env = process.env,
  runtime = null,
  now = Date.now(),
} = {}) {
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));
  try {
    const session = await rt.requireTenantSession(tenantId);
    const identities = await rt.liveData.readLicenseIdentities(session);
    const leased = (identities ?? []).filter((row) => row?.isLeased === true);

    const summaryPage = await rt.liveData
      .readMessagingConversationSummaries(session)
      .catch(() => []);
    const summaryByLicense = new Map();
    for (const row of summaryPage ?? []) {
      if (row?.licenseId && !summaryByLicense.has(row.licenseId)) {
        summaryByLicense.set(row.licenseId, row);
      }
    }

    // Check recent check-in drafts & open tickets in Turso so we never double-draft.
    const cutoff = now - cooldownMs;
    const { results: recentDraftRows } = await rt.db
      .prepare(
        `SELECT license_id, state, context_json, created_at
         FROM cm_drafts
         WHERE tenant_id = ?1
           AND kind IN ('check_in', 'welcome', 'useful_followup')
           AND (created_at >= ?2 OR state = 'pending')`,
      )
      .bind(tenantId, cutoff)
      .all();

    const blockedLicenses = new Set();
    for (const row of recentDraftRows ?? []) {
      if (!row?.license_id) continue;
      if (row.state === "pending" || Number(row.created_at) >= cutoff) {
        blockedLicenses.add(row.license_id);
        continue;
      }
      try {
        const ctx = JSON.parse(row.context_json || "{}");
        if (slotKey && ctx.slotKey === slotKey) blockedLicenses.add(row.license_id);
      } catch {
        // Ignore malformed context_json.
      }
    }

    const { results: openTicketRows } = await rt.db
      .prepare(
        `SELECT license_id FROM cm_tickets WHERE tenant_id = ?1 AND state = 'open' AND license_id IS NOT NULL`,
      )
      .bind(tenantId)
      .all();
    for (const row of openTicketRows ?? []) {
      if (row?.license_id) blockedLicenses.add(row.license_id);
    }

    const due = [];
    const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));
    for (const item of leased) {
      if (due.length >= maxItems) break;
      if (blockedLicenses.has(item.id)) continue;

      const summary = summaryByLicense.get(item.id) ?? null;
      const lastActivityMs = summary?.latestActivityAt ? Date.parse(summary.latestActivityAt) : 0;
      if (Number.isFinite(lastActivityMs) && lastActivityMs >= cutoff) continue;

      const metrics = await rt.liveData
        .readOwnedLicenseUloMetrics(session, { licenseId: item.id })
        .catch(() => null);

      due.push({
        licenseId: item.id,
        licenseAlias: item.alias ?? summary?.alias ?? null,
        conversationId: summary?.conversationId ?? null,
        lastContactAt: Number.isFinite(lastActivityMs) && lastActivityMs > 0 ? lastActivityMs : null,
        metrics,
      });
    }

    return due;
  } finally {
    if (ownsRuntime) rt.close();
  }
}

/**
 * Send a 1:1 message safely via Unetwork `messaging_send_message` with:
 *   1) Durable session + ownership + eligibility verification
 *   2) Optional thread-head check (`expectedHeadMessageId`)
 *   3) CAS claim on `cm_drafts` (if `draftId` provided) before any POST
 *   4) Single POST attempt (never blind-retrying uncertain POSTs)
 *   5) Readback verification via `readMessagingConversation`
 */
export async function sendCommunityOneToOne({
  tenantId,
  licenseId,
  conversationId = null,
  body,
  expectedHeadMessageId = null,
  draftId = null,
  env = process.env,
  runtime = null,
  now = Date.now,
} = {}) {
  if (!tenantId) throw new ProviderError("TENANT_ID_REQUIRED", 400);
  const gate = communityDispatchGate(env);
  if (!gate.ok) return { ok: false, state: gate.state, code: gate.code };
  const normalizedBody = normalizeMessageBody(body);
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));

  try {
    const session = await rt.requireTenantSession(tenantId);
    const target = await rt.liveData.readOwnedMessagingTarget(session, {
      licenseId,
      ...(conversationId ? { conversationId } : {}),
    });
    assertMessagingEligible(target);
    // Account-level opt-in, read fresh at dispatch time on every retry.
    if ((await rt.liveData.readMessagingOptIn(session)) !== true) {
      throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
    }

    if (!target.conversationId) {
      throw new ProviderError("MESSAGING_CONVERSATION_REQUIRED", 409);
    }

    const before = await rt.liveData.readMessagingConversation(session, {
      ...target,
      subjectId: session.subjectId,
    });
    if (!before) {
      throw new ProviderError("MESSAGING_CONVERSATION_REQUIRED", 409);
    }

    normalizeMessagingConversation(before, {
      licenseId: target.licenseId,
      leaseId: target.leaseId,
      subjectId: session.subjectId,
    });

    const orderedBefore = orderConversationMessages(before.messages, session.subjectId);
    const currentHeadId = orderedBefore.at(-1)?.id ?? null;
    if (expectedHeadMessageId && currentHeadId && currentHeadId !== expectedHeadMessageId) {
      return {
        ok: false,
        state: "thread_head_changed",
        licenseId: target.licenseId,
        leaseId: target.leaseId,
        conversationId: target.conversationId,
        latestMessageId: currentHeadId,
      };
    }

    // Atomic claim on cm_drafts before any upstream POST. The claim stamps a unique
    // `claim:` marker into sent_message_id (only while it is NULL), so exactly one
    // worker can win; a retried step or concurrent approval gets changes === 0.
    // The marker is replaced by the real message id on success and deliberately
    // left in place when delivery is unconfirmed, so an uncertain POST is never
    // blindly re-sent.
    if (draftId) {
      const claim = await rt.db
        .prepare(
          `UPDATE cm_drafts
           SET sent_message_id = ?3, updated_at = ?4
           WHERE tenant_id = ?1
             AND draft_id = ?2
             AND state IN ('approved', 'edited')
             AND sent_message_id IS NULL`,
        )
        .bind(tenantId, draftId, `claim:${crypto.randomUUID()}`, now())
        .run();
      if (claim?.meta?.changes !== 1) {
        return {
          ok: false,
          state: "already_claimed_or_closed",
          licenseId: target.licenseId,
          leaseId: target.leaseId,
          conversationId: target.conversationId,
        };
      }
    }

    const beforeIds = messageIds(before);
    const dispatchStartedAt = now();
    let responseMessage = null;
    let postError = null;

    try {
      const response = await rt.request(MESSAGING_COMMAND_CONTRACT.path, {
        method: "POST",
        accessToken: session.accessToken,
        body: { leaseId: target.leaseId, body: normalizedBody },
      });
      if (
        response?.message &&
        response.message.senderUserId === session.subjectId &&
        response.message.body === normalizedBody
      ) {
        responseMessage = response.message;
      }
    } catch (error) {
      // Never blind-retry an uncertain POST: readback below decides whether
      // the provider committed the message.
      postError = error;
    }

    // Readback verification.
    let verified = null;
    try {
      const after = await rt.liveData.readMessagingConversation(session, {
        ...target,
        subjectId: session.subjectId,
      });
      if (after) {
        normalizeMessagingConversation(after, {
          licenseId: target.licenseId,
          leaseId: target.leaseId,
          subjectId: session.subjectId,
        });
        const sent = sentMessageFromConversation(after, {
          body: normalizedBody,
          beforeIds,
          responseMessage,
          subjectId: session.subjectId,
        });
        if (sent && !beforeIds.has(sent.id) && Date.parse(sent.sentAt) >= dispatchStartedAt - 10_000) {
          verified = sent;
        }
      }
    } catch {
      // A readback failure does not prove non-delivery; surface unconfirmed.
    }

    if (verified) {
      return {
        ok: true,
        state: "sent",
        licenseId: target.licenseId,
        leaseId: target.leaseId,
        conversationId: target.conversationId,
        messageId: verified.id,
        sentAt: verified.sentAt,
      };
    }

    return {
      ok: false,
      state: "unconfirmed",
      licenseId: target.licenseId,
      leaseId: target.leaseId,
      conversationId: target.conversationId,
      status: postError?.status ?? null,
      code: postError?.code ?? null,
      retryAfterMs: postError?.retryAfterMs ?? null,
    };
  } finally {
    if (ownsRuntime) rt.close();
  }
}

/**
 * Send a bulk broadcast chunk via Unetwork `messaging_mass_message_send`
 * with readback verification via `messaging_conversations_list`.
 *
 * Gates (checked on every call, so on every retry):
 *   - kill switches + live-messaging opt-ins (`communityDispatchGate`)
 *   - account messaging opt-in and per-lease tenant ownership: only leases the
 *     tenant's own session lists as messageable are ever POSTed
 *   - reconcile before re-POST: leases whose conversation already shows this
 *     body are NOT posted again and are reported as `deliveredLeaseIds`
 *
 * The result reports delivery per lease. Only `deliveredLeaseIds` are confirmed;
 * `unconfirmedLeaseIds` were posted but could not be verified, and callers must
 * not mark them sent nor re-POST them blindly.
 */
export async function sendBroadcastChunk({
  tenantId,
  leaseIds,
  body,
  env = process.env,
  runtime = null,
  now = Date.now,
} = {}) {
  if (!tenantId) throw new ProviderError("TENANT_ID_REQUIRED", 400);
  const gate = communityDispatchGate(env);
  if (!gate.ok) {
    return { ok: false, killSwitch: gate.state === "kill_switch", gated: true, state: gate.state, code: gate.code };
  }
  const normalizedBody = normalizeMessageBody(body);
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));
  try {
    const session = await rt.requireTenantSession(tenantId);
    const index = await readTenantRecipientIndex(rt, session);
    const requested = [...new Set(Array.isArray(leaseIds) ? leaseIds : [])];
    const owned = requested.filter((id) => index.has(id));
    const ineligibleLeaseIds = requested.filter((id) => !index.has(id));
    if (owned.length === 0) {
      return { ok: false, code: "NO_ELIGIBLE_RECIPIENTS", ineligibleLeaseIds, deliveredLeaseIds: [], unconfirmedLeaseIds: [] };
    }

    // Reconcile first: never re-POST to a conversation that already has this body.
    const sinceMs = now() - 24 * 60 * 60 * 1000;
    const before = await readMassConversations(rt.request, session).catch(() => null);
    const alreadyIds = before ? deliveredConversationIds(before, normalizedBody, sinceMs) : new Set();
    const alreadyDelivered = owned.filter((id) => alreadyIds.has(index.get(id).conversationId));
    const toPost = owned.filter((id) => !alreadyIds.has(index.get(id).conversationId));
    if (toPost.length === 0) {
      return { ok: true, sentCount: 0, deliveredLeaseIds: alreadyDelivered, unconfirmedLeaseIds: [], ineligibleLeaseIds, deliveredConversationIds: [] };
    }

    const dispatchStartedAt = now();
    let sentCount = 0;
    let postError = null;
    try {
      const res = await postMassMessage({
        request: rt.request,
        session,
        leaseIds: toPost,
        body: normalizedBody,
      });
      sentCount = res.sentCount;
    } catch (error) {
      if (isMassRateLimit(error)) {
        return {
          ok: false,
          rateLimited: true,
          retryAfterMs: error?.retryAfterMs ?? 60_000,
          code: error?.code ?? "PROVIDER_HTTP_429",
          ineligibleLeaseIds,
          deliveredLeaseIds: alreadyDelivered,
          unconfirmedLeaseIds: [],
        };
      }
      if (isMassOptInRefusal(error)) {
        // Provider refused before delivering anything.
        return { ok: false, optInRefused: true, code: error.code, ineligibleLeaseIds, deliveredLeaseIds: alreadyDelivered, unconfirmedLeaseIds: [] };
      }
      postError = error;
    }

    const after = await readMassConversations(rt.request, session).catch(() => null);
    const deliveredIds = after
      ? deliveredConversationIds(after, normalizedBody, dispatchStartedAt - 10_000)
      : new Set();
    const confirmed = toPost.filter((id) => deliveredIds.has(index.get(id).conversationId));
    const unconfirmed = toPost.filter((id) => !deliveredIds.has(index.get(id).conversationId));

    if (postError && confirmed.length === 0) {
      // Uncertain outcome and nothing verified: surface for review, never "sent".
      const err = postError;
      err.unconfirmedLeaseIds = unconfirmed;
      throw err;
    }

    return {
      ok: true,
      sentCount,
      deliveredLeaseIds: [...alreadyDelivered, ...confirmed],
      unconfirmedLeaseIds: unconfirmed,
      ineligibleLeaseIds,
      deliveredConversationIds: [...deliveredIds],
    };
  } finally {
    if (ownsRuntime) rt.close();
  }
}

/**
 * Reconcile previously unconfirmed broadcast deliveries (read-only, never POSTs).
 * `items` is `[{ leaseId, body }]`; returns the lease ids whose conversation now
 * shows that exact body as the last message. Everything else stays unconfirmed.
 */
export async function confirmBroadcastDelivery({
  tenantId,
  items = [],
  env = process.env,
  runtime = null,
  now = Date.now,
} = {}) {
  if (!tenantId) throw new ProviderError("TENANT_ID_REQUIRED", 400);
  if (items.length === 0) return { deliveredLeaseIds: [] };
  const ownsRuntime = !runtime;
  const rt = runtime ?? (await openCommunityRuntime({ env }));
  try {
    const session = await rt.requireTenantSession(tenantId);
    const index = await readTenantRecipientIndex(rt, session);
    const conversations = await readMassConversations(rt.request, session);
    const sinceMs = now() - 7 * 24 * 60 * 60 * 1000;
    const deliveredLeaseIds = [];
    for (const item of items) {
      const row = index.get(item.leaseId);
      if (!row?.conversationId) continue;
      const ids = deliveredConversationIds(conversations, normalizeMessageBody(item.body), sinceMs);
      if (ids.has(row.conversationId)) deliveredLeaseIds.push(item.leaseId);
    }
    return { deliveredLeaseIds };
  } finally {
    if (ownsRuntime) rt.close();
  }
}
