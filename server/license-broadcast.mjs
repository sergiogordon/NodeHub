import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { normalizeMessageBody } from "./license-messaging.mjs";
import {
  boundLeasedLicenseIdSet,
  buildBroadcastAudiencesFromMassRows,
  massAudienceToBroadcastEnvelope,
  MESSAGING_MASS_AUDIENCE_MAX_RECIPIENTS,
} from "./messaging-mass-recipients.mjs";
import {
  BULK_MIN_INTERVAL_MS,
  BULK_RATE_LIMIT_BACKOFF_MS,
  MESSAGING_MASS_SEND_CONTRACT,
  bulkChunkSize,
  deliveredConversationIds,
  isMassOptInRefusal,
  isMassRateLimit,
  massLeaseIndex,
  planMassTargets,
  postMassMessage,
  readMassConversations,
} from "./messaging-mass-send.mjs";

export const MESSAGING_BROADCAST_AUDIENCE_ROUTE = "/api/licenses/messaging/broadcast/audience";
export const MESSAGING_BROADCAST_PREVIEW_ROUTE = "/api/licenses/messaging/broadcast/preview";
export const MESSAGING_BROADCAST_CONFIRM_ROUTE = "/api/licenses/messaging/broadcast/confirm";
export const MESSAGING_BROADCAST_ROUTES = new Set([
  MESSAGING_BROADCAST_AUDIENCE_ROUTE,
  MESSAGING_BROADCAST_PREVIEW_ROUTE,
  MESSAGING_BROADCAST_CONFIRM_ROUTE,
]);

// The two audiences an operator chooses between. Both resolve identically and
// differ only in how many licenses one operator's message reaches:
//
//   - `all_eligible_ulos` selects one representative license per eligible
//     operator, so an operator leasing several licenses is addressed once;
//   - `bound_communications_enabled` selects every eligible license, so an
//     operator leasing several licenses is addressed once per license.
export const MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS = "all_eligible_ulos";
export const MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED = "bound_communications_enabled";
export const MESSAGING_BROADCAST_AUDIENCES = Object.freeze([
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
]);
// `all_ulos` is accepted for the same audience because two clients are being
// written against this contract in parallel and both spellings name one rule.
// The canonical id is what every response echoes.
const AUDIENCE_ALIASES = new Map([
  [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS],
  ["all_ulos", MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS],
  [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED, MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED],
]);

// Dashboard broadcasts use messaging_mass_message_send. The single-lease
// command stays the 1:1 conversation reply. Confirm refuses with
// LIVE_BROADCAST_NOT_ACCEPTED only when this process has no provider request
// to make that mass call.
export const MESSAGING_BROADCAST_CONTRACT = Object.freeze({
  id: "messaging.broadcast",
  sendImplemented: true,
  liveAccepted: false,
  confirmationRequired: true,
  readbackRequired: true,
  maxBodyLength: 5000,
  maxRecipients: 25,
  sampleSize: 5,
  concurrency: 4,
  rateLimitPerMinute: 12,
});

// One audience read spends two account reads plus one eligibility read per
// candidate, and every one of those is a Worker subrequest. The recipient bound
// keeps the request inside the same per-invocation ceiling the license directory
// and the fleet scan already budget against: an audience bigger than the bound is
// answered as partial coverage rather than discovering the platform limit as an
// opaque failure, and the preview refuses a partial audience outright.
export const MESSAGING_BROADCAST_MAX_RECIPIENTS = MESSAGING_BROADCAST_CONTRACT.maxRecipients;

const TTL_MS = 120000;
const MAX_PREVIEWS = 256;
const CONFIRMATION_ID = /^[A-Za-z0-9_-]{43}$/;
const SAFE_CODE = /^[A-Z0-9_]{1,80}$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// Exclusion reasons the selection step adds on top of the provider's own codes.
// They are never provider data and never carry an identifier.
const DUPLICATE_ULO_REASON = "DUPLICATE_ULO";
const UNRESOLVED_ULO_REASON = "ULO_IDENTITY_UNAVAILABLE";
const TRUNCATED_REASON = "AUDIENCE_TRUNCATED";
const ELIGIBILITY_UNAVAILABLE_REASON = "MESSAGING_ELIGIBILITY_UNAVAILABLE";

function exact(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || keys.some((key) => !Object.hasOwn(body, key))) {
    throw new ProviderError("MESSAGING_BROADCAST_REQUEST_INVALID", 400);
  }
}

function resolveAudienceId(value) {
  return typeof value === "string" ? AUDIENCE_ALIASES.get(value) ?? null : null;
}

export function parseMessagingBroadcastAudienceQuery(params = new URLSearchParams()) {
  if (!(params instanceof URLSearchParams)) throw new ProviderError("MESSAGING_BROADCAST_QUERY_INVALID", 400);
  for (const key of params.keys()) {
    if (key !== "audience" || params.getAll(key).length !== 1) throw new ProviderError("MESSAGING_BROADCAST_QUERY_INVALID", 400);
  }
  const audience = resolveAudienceId(params.get("audience"));
  if (audience === null) throw new ProviderError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 400);
  return audience;
}

function safeReason(value) {
  if (typeof value !== "string" || !SAFE_CODE.test(value)) return "MESSAGING_NOT_ELIGIBLE";
  return value;
}

function safeAlias(value, maxLength = 120) {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return null;
  const normalized = value.trim().replace(/[\r\n\t]+/g, " ");
  return normalized ? normalized.slice(0, maxLength) : null;
}

function source(id, state = "ok") {
  return { id, state };
}

/**
 * Classify one bound, leased license against the provider's own eligibility
 * record for that license.
 *
 * The provider answers this RPC per license, so every row it returns already
 * belongs to the requested license. A row is only used when it names this session
 * as the UNO; a row naming a different UNO is the same integrity failure the
 * single-license target read raises. A license the provider answers without any
 * usable row is unresolved, never selected.
 */
function classify(rows, subjectId) {
  if (!Array.isArray(rows) || rows.length === 0) return { state: "unresolved", reason: ELIGIBILITY_UNAVAILABLE_REASON };
  const row = rows.find((candidate) => candidate?.unoUserId === subjectId && candidate.isEligible === true)
    ?? rows.find((candidate) => candidate?.unoUserId === subjectId);
  if (!row) {
    if (rows.some((candidate) => typeof candidate?.unoUserId === "string" && candidate.unoUserId && candidate.unoUserId !== subjectId)) {
      throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    }
    return { state: "unresolved", reason: ELIGIBILITY_UNAVAILABLE_REASON };
  }
  const optedOut = row.unoOptedIn === false || row.uloOptedIn === false;
  if (row.isEligible !== true || optedOut || typeof row.activeLeaseId !== "string" || !row.activeLeaseId) {
    return { state: "excluded", reason: safeReason(row.reason) };
  }
  return { state: "eligible", uloUserId: typeof row.uloUserId === "string" && row.uloUserId ? row.uloUserId : null };
}

async function mapPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function consume() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, consume));
  return results;
}

let communityIdCollator;
function communityCandidates(identities, afterLicenseId) {
  // Preserve localeCompare's default ordering and stable ties. Only the next
  // four candidates need ordering/aliases; the complete scan still proves the
  // exact unique bound/leased total and whether another page exists.
  const compare = (communityIdCollator ??= new Intl.Collator()).compare;
  const seen = new Set(), selected = [];
  let total = 0, remaining = 0;
  for (const identity of identities) {
    if (!identity || typeof identity.id !== "string" || !identity.id || seen.has(identity.id)) continue;
    seen.add(identity.id);
    if (identity.isBound !== true || identity.isLeased !== true) continue;
    total++;
    if (afterLicenseId !== null && compare(identity.id, afterLicenseId) <= 0) continue;
    remaining++;
    let index = selected.length;
    while (index > 0 && compare(identity.id, selected[index - 1].id) < 0) index--;
    if (index < 4) {
      selected.splice(index, 0, identity);
      if (selected.length > 4) selected.pop();
    }
  }
  return { total, hasNext: remaining > selected.length,
    checked: selected.map(identity => ({ licenseId: identity.id, alias: safeAlias(identity.alias) })) };
}

export function createMessagingBroadcast({
  sessions,
  readMessagingOptIn,
  readLicenseIdentities,
  readMessagingEligibility,
  readMassMessageRecipients = null,
  request = null,
  now = Date.now,
  liveAccepted = true,
  maxRecipients = MESSAGING_BROADCAST_MAX_RECIPIENTS,
  massMaxRecipients = MESSAGING_MASS_AUDIENCE_MAX_RECIPIENTS,
  sampleSize = MESSAGING_BROADCAST_CONTRACT.sampleSize,
  concurrency = MESSAGING_BROADCAST_CONTRACT.concurrency,
  rateLimitPerMinute = MESSAGING_BROADCAST_CONTRACT.rateLimitPerMinute,
} = {}) {
  if (!sessions || typeof sessions.requireSession !== "function" || typeof readMessagingOptIn !== "function" || typeof readLicenseIdentities !== "function" || typeof readMessagingEligibility !== "function") {
    throw new Error("MESSAGING_BROADCAST_DEPENDENCY_INVALID");
  }
  if (readMassMessageRecipients !== null && typeof readMassMessageRecipients !== "function") {
    throw new Error("MESSAGING_BROADCAST_MASS_RECIPIENTS_INVALID");
  }
  if (!Number.isInteger(maxRecipients) || maxRecipients < 1 || maxRecipients > MESSAGING_BROADCAST_MAX_RECIPIENTS) throw new Error("MESSAGING_BROADCAST_MAX_RECIPIENTS_INVALID");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MESSAGING_BROADCAST_CONTRACT.concurrency) throw new Error("MESSAGING_BROADCAST_CONCURRENCY_INVALID");

  const previews = new Map();
  const limits = new WeakMap();
  const bulkPace = new Map();
  const massSendReady = typeof request === "function" && liveAccepted !== false && MESSAGING_MASS_SEND_CONTRACT.bulkSendImplemented;

  function limit(session) {
    const timestamp = now();
    for (const [id, value] of previews) if (value.expiresAt <= timestamp) previews.delete(id);
    const existing = limits.get(session);
    if (!existing || existing.until <= timestamp) limits.set(session, { count: 1, until: timestamp + 60000 });
    else if (++existing.count > rateLimitPerMinute) throw new ProviderError("MESSAGING_BROADCAST_RATE_LIMITED", 429);
  }

  async function currentSession(context) {
    return sessions.requireSession(context);
  }

  /**
   * Resolve one audience for one session.
   *
   * A candidate is a license that is bound, under an active lease, and owned by
   * the session's own account. A candidate is eligible when the provider's own
   * eligibility record for that license is eligible and both opt-ins are on. The
   * account-level messaging opt-in gates the whole audience: with it off, no
   * license is contactable and the read answers `MY_OPT_IN_REQUIRED`.
   *
   * Every checked license lands in exactly one bucket, so
   * `eligible + excluded + unresolved === checked` always holds.
   */
  async function resolveAudienceFromMass(session, audienceId, options = {}) {
    if (typeof readMassMessageRecipients !== "function") throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 503);
    const recipientCap = options.maxRecipients ?? massMaxRecipients;
    if (!options.skipLimit) limit(session);
    const optedIn = await readMessagingOptIn(session);
    if (optedIn !== true) throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
    const [rows, identities] = await Promise.all([
      readMassMessageRecipients(session),
      readLicenseIdentities(session),
    ]);
    if (!Array.isArray(identities)) throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 502);
    const bound = boundLeasedLicenseIdSet(identities);
    const bundle = buildBroadcastAudiencesFromMassRows(rows, { boundLicenseIds: bound, maxRecipients: recipientCap });
    const segment = bundle.segments[audienceId];
    if (!segment) throw new ProviderError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 400);
    const envelope = massAudienceToBroadcastEnvelope(audienceId, segment, new Date(now()).toISOString());
    return {
      session,
      audience: envelope.audience,
      recipients: envelope.recipients,
      excluded: envelope.excluded,
      coverage: envelope.coverage,
      counts: envelope.counts,
      exclusions: envelope.exclusions,
      partial: envelope.partial,
      sources: [
        source("messaging.opt-in"),
        source("licenses.ids"),
        source("messaging.massMessageRecipients"),
      ],
      massRows: rows,
    };
  }

  async function resolveAudience(context, audienceId, communityPage = null, options = {}) {
    const session = communityPage?.session ?? options.session ?? await currentSession(context);
    // Internal server pagination is a single logical read. Charging every
    // four-recipient page against the caller's preview/audience limit makes a
    // sufficiently large audience impossible to inspect or draft. Public
    // audience, preview, confirm, and community routes remain rate limited.
    if (!options.skipLimit && !communityPage?.internal) limit(session);
    const optedIn = await readMessagingOptIn(session);
    if (optedIn !== true) throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
    const identities = await readLicenseIdentities(session);
    if (!Array.isArray(identities)) throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 502);

    let total, checked, hasNext;
    if (communityPage) {
      ({ total, checked, hasNext } = communityCandidates(identities, communityPage.afterLicenseId));
    } else {
      const seen = new Set();
      const candidates = [];
      for (const identity of identities) {
        if (!identity || typeof identity.id !== "string" || !identity.id || seen.has(identity.id)) continue;
        seen.add(identity.id);
        if (identity.isBound !== true || identity.isLeased !== true) continue;
        candidates.push({ licenseId: identity.id, alias: safeAlias(identity.alias) });
      }
      // Broadcasts retain their alias ordering and representative selection.
      candidates.sort((left, right) => (left.alias ?? "").localeCompare(right.alias ?? "") || left.licenseId.localeCompare(right.licenseId));
      total = candidates.length;
      checked = candidates.slice(0, maxRecipients);
    }
    const classified = await mapPool(checked, concurrency, async (candidate) => {
      let rows;
      try {
        rows = await readMessagingEligibility(session, candidate.licenseId);
      } catch (error) {
        // A cross-account read is an integrity failure and stops the audience.
        if (error instanceof ProviderError && error.status === 401) throw error;
        return { ...candidate, state: "unresolved", reason: safeReason(error?.code) };
      }
      return { ...candidate, ...classify(rows, session.subjectId) };
    });

    const recipients = [];
    const excluded = [];
    const exclusionCounts = new Map();
    const selectedUlos = options.selectedUlos ?? new Set();
    let unresolved = 0;
    let uloCountComplete = true;
    const exclude = (candidate, reason) => {
      excluded.push({ licenseId: candidate.licenseId, alias: candidate.alias, reason });
      exclusionCounts.set(reason, (exclusionCounts.get(reason) ?? 0) + 1);
    };
    for (const result of classified) {
      if (result.state === "unresolved") {
        unresolved += 1;
        continue;
      }
      if (result.state !== "eligible") {
        exclude(result, result.reason);
        continue;
      }
      if (audienceId === MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS) {
        // Without the operator identity a license cannot be deduplicated, so it
        // is never selected into a one-message-per-operator audience.
        if (!result.uloUserId) {
          exclude(result, UNRESOLVED_ULO_REASON);
          continue;
        }
        if (selectedUlos.has(result.uloUserId)) {
          exclude(result, DUPLICATE_ULO_REASON);
          continue;
        }
        selectedUlos.add(result.uloUserId);
      } else if (result.uloUserId) {
        selectedUlos.add(result.uloUserId);
      } else {
        uloCountComplete = false;
      }
      recipients.push({ licenseId: result.licenseId, alias: result.alias });
    }

    const truncated = total > checked.length;
    const coverageState = truncated || unresolved > 0 ? "partial" : "complete";
    const coverageReason = truncated && unresolved > 0 ? "audience_truncated_and_unresolved"
      : truncated ? "audience_truncated"
      : unresolved > 0 ? "some_targets_unresolved"
      : undefined;
    const audience = {
      id: audienceId,
      boundLeasedLicenses: total,
      checkedLicenses: checked.length,
      eligibleLicenses: recipients.length,
      // Several bound licenses can be leased to the same operator, so the
      // operator count is derived from provider identifiers server-side and only
      // the number is published.
      eligibleUlos: selectedUlos.size,
      eligibleUloCountComplete: uloCountComplete,
      excludedLicenses: excluded.length,
      unresolvedLicenses: unresolved,
      truncated,
      maxRecipients,
    };
    return {
      session,
      ...(communityPage ? { nextCursor: hasNext ? checked.at(-1).licenseId : null } : {}),
      audience,
      recipients,
      excluded,
      coverage: {
        state: coverageState,
        ...(coverageReason ? { reason: coverageReason } : {}),
        checkedLicenses: checked.length,
        truncated,
        maxRecipients,
      },
      // `counts.excluded` is every candidate the audience does not address, so
      // `totalLicenses - eligible` always reconciles with it, truncated
      // candidates included. `audience.excludedLicenses` stays the narrower
      // concrete number of checked licenses that were classified out.
      counts: { totalLicenses: total, eligible: recipients.length, excluded: total - recipients.length },
      // The aggregated breakdown over the same licenses the per-license
      // `excluded` list names, plus the buckets that list cannot hold.
      exclusions: [
        ...[...exclusionCounts].map(([reason, count]) => ({ reason, count })),
        ...(unresolved > 0 ? [{ reason: ELIGIBILITY_UNAVAILABLE_REASON, count: unresolved }] : []),
        ...(truncated ? [{ reason: TRUNCATED_REASON, count: total - checked.length }] : []),
      ].sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason)),
      partial: coverageState !== "complete",
      sources: [
        source("messaging.opt-in"),
        source("licenses.ids"),
        // `partial` is an envelope state, not a source state: a per-license read
        // that did not resolve is reported as an errored source here.
        source("messaging.eligibility", unresolved > 0 ? "error" : "ok"),
      ],
    };
  }

  async function audience(context, params) {
    const audienceId = parseMessagingBroadcastAudienceQuery(params);
    const resolved = typeof readMassMessageRecipients === "function"
      ? await resolveAudienceFromMass(await currentSession(context), audienceId, { maxRecipients: massMaxRecipients })
      : await resolveAudience(context, audienceId);
    return {
      version: 1,
      route: MESSAGING_BROADCAST_AUDIENCE_ROUTE,
      state: resolved.partial ? "partial" : "ok",
      ...(resolved.partial ? { reason: "partial_coverage" } : {}),
      data: {
        source: "upstream",
        optedIn: true,
        audience: resolved.audience,
        recipients: resolved.recipients,
        excluded: resolved.excluded,
        // The same resolution in the flat shape. The mode is repeated as
        // `audience.id`, because `audience` is the nested object and cannot also
        // be the id.
        coverage: resolved.coverage,
        counts: resolved.counts,
        exclusions: resolved.exclusions,
        sample: resolved.recipients.slice(0, sampleSize),
        fetchedAt: new Date(now()).toISOString(),
      },
      sources: resolved.sources,
    };
  }

  async function preview(context, body) {
    exact(body, ["audience", "body"]);
    const audienceId = resolveAudienceId(body.audience);
    if (audienceId === null) throw new ProviderError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 400);
    const messageBody = normalizeMessageBody(body.body);
    const resolved = typeof readMassMessageRecipients === "function"
      ? await resolveAudienceFromMass(await currentSession(context), audienceId, { maxRecipients: massMaxRecipients })
      : await resolveAudience(context, audienceId);
    // A partial audience is never previewed as if it were the whole audience:
    // the client blocks on partial coverage and so does the server.
    if (resolved.partial) throw new ProviderError("MESSAGING_BROADCAST_PARTIAL_AUDIENCE", 409);
    if (resolved.recipients.length === 0) throw new ProviderError("MESSAGING_BROADCAST_EMPTY_AUDIENCE", 409);
    if (previews.size >= MAX_PREVIEWS) throw new ProviderError("MESSAGING_BROADCAST_CAPACITY", 429);
    const confirmationId = randomBytes(32).toString("base64url");
    const expiresAt = now() + TTL_MS;
    previews.set(confirmationId, {
      session: resolved.session,
      audience: audienceId,
      // Only the license ids are retained: lease and participant identifiers are
      // re-derived from the provider at any future send, never stored here.
      licenseIds: resolved.recipients.map((recipient) => recipient.licenseId),
      body: messageBody,
      expiresAt,
    });
    return {
      version: 1,
      ok: true,
      state: "preview",
      audience: resolved.audience,
      recipients: resolved.recipients,
      recipientCount: resolved.recipients.length,
      coverage: resolved.coverage,
      counts: resolved.counts,
      exclusions: resolved.exclusions,
      confirmationId,
      messageLength: messageBody.length,
      expiresAt: new Date(expiresAt).toISOString(),
      confirmationRequired: true,
      readbackRequired: MESSAGING_BROADCAST_CONTRACT.readbackRequired,
      liveAccepted: massSendReady,
    };
  }

  function continuationPreview(previewValue, { licenseIds, bulkBatches, acceptedCount, failedCount }) {
    const confirmationId = randomBytes(32).toString("base64url");
    previews.set(confirmationId, {
      session: previewValue.session,
      audience: previewValue.audience,
      licenseIds,
      body: previewValue.body,
      expiresAt: now() + TTL_MS,
      bulkBatches,
      originalRecipientCount: previewValue.originalRecipientCount ?? previewValue.licenseIds.length,
      acceptedCount,
      failedCount,
    });
    return confirmationId;
  }

  async function confirm(context, body) {
    const session = await currentSession(context);
    exact(body, ["confirmationId"]);
    if (typeof body.confirmationId !== "string" || !CONFIRMATION_ID.test(body.confirmationId)) throw new ProviderError("MESSAGING_BROADCAST_CONFIRMATION_INVALID", 400);
    const previewValue = previews.get(body.confirmationId);
    if (!previewValue || previewValue.session !== session || previewValue.expiresAt <= now()) throw new ProviderError("MESSAGING_BROADCAST_CONFIRMATION_INVALID", 409);
    previews.delete(body.confirmationId);
    if (!massSendReady || typeof readMassMessageRecipients !== "function") throw new ProviderError("LIVE_BROADCAST_NOT_ACCEPTED", 503);
    const pacedUntil = bulkPace.get(session.subjectId) ?? 0;
    if (pacedUntil > now()) {
      previews.set(body.confirmationId, previewValue);
      throw new ProviderError("MESSAGING_BROADCAST_RATE_LIMITED", 429);
    }

    const resolved = await resolveAudienceFromMass(session, previewValue.audience, { skipLimit: true });
    const byLicense = massLeaseIndex(resolved.massRows);
    const before = await readMassConversations(request, session);
    const delivered = deliveredConversationIds(before, previewValue.body);
    const planned = planMassTargets({
      licenseIds: previewValue.licenseIds,
      byLicense,
      deliveredIds: delivered,
      limit: bulkChunkSize(previewValue.bulkBatches ?? 0),
    });
    const originalRecipientCount = previewValue.originalRecipientCount ?? previewValue.licenseIds.length;
    const acceptedBefore = previewValue.acceptedCount ?? 0;
    const failedBefore = previewValue.failedCount ?? 0;
    const checkedAt = new Date(now()).toISOString();
    const dispatchStart = now();

    if (planned.chunk.length === 0) {
      const acceptedCount = acceptedBefore + planned.already.length;
      const failedCount = failedBefore + planned.failed.length;
      const pendingCount = planned.remaining.length;
      if (pendingCount > 0) {
        const continuationConfirmationId = continuationPreview(previewValue, {
          licenseIds: planned.remaining.map(row => row.licenseId),
          bulkBatches: previewValue.bulkBatches ?? 0,
          acceptedCount,
          failedCount,
        });
        return {
          state: "partial",
          recipientCount: originalRecipientCount,
          acceptedCount,
          failedCount,
          pendingCount,
          chunkSize: 0,
          nextChunkSize: bulkChunkSize(previewValue.bulkBatches ?? 0),
          continuationConfirmationId,
          retryAfterMs: 0,
          checkedAt,
        };
      }
      return {
        state: failedCount + acceptedCount === originalRecipientCount ? "verified" : "unconfirmed",
        recipientCount: originalRecipientCount,
        acceptedCount,
        failedCount,
        pendingCount: 0,
        chunkSize: 0,
        checkedAt,
      };
    }

    bulkPace.set(session.subjectId, now() + BULK_MIN_INTERVAL_MS);
    let providerSentCount = 0;
    try {
      const result = await postMassMessage({
        request,
        session,
        leaseIds: planned.chunk.map(row => row.leaseId),
        body: previewValue.body,
      });
      providerSentCount = result.sentCount;
    } catch (error) {
      if (isMassRateLimit(error) || isMassOptInRefusal(error)) {
        if (isMassRateLimit(error)) bulkPace.set(session.subjectId, now() + BULK_RATE_LIMIT_BACKOFF_MS);
        previews.set(body.confirmationId, {
          ...previewValue,
          licenseIds: [...planned.chunk, ...planned.remaining].map(row => row.licenseId),
          acceptedCount: acceptedBefore + planned.already.length,
          failedCount: failedBefore + planned.failed.length,
          originalRecipientCount,
          expiresAt: now() + TTL_MS,
        });
        throw error?.code === "MESSAGING_BROADCAST_RATE_LIMITED" || isMassRateLimit(error)
          ? new ProviderError("MESSAGING_BROADCAST_RATE_LIMITED", 429)
          : error;
      }
      const acceptedCount = acceptedBefore + planned.already.length;
      const failedCount = failedBefore + planned.failed.length;
      const pendingCount = planned.remaining.length;
      const continuationConfirmationId = pendingCount > 0 ? continuationPreview(previewValue, {
        licenseIds: planned.remaining.map(row => row.licenseId),
        bulkBatches: (previewValue.bulkBatches ?? 0) + 1,
        acceptedCount,
        failedCount,
      }) : undefined;
      return {
        state: pendingCount > 0 ? "partial" : "unconfirmed",
        recipientCount: originalRecipientCount,
        acceptedCount,
        failedCount,
        pendingCount,
        unconfirmedCount: planned.chunk.length,
        chunkSize: planned.chunk.length,
        providerSentCount,
        ...(continuationConfirmationId ? { continuationConfirmationId, nextChunkSize: bulkChunkSize((previewValue.bulkBatches ?? 0) + 1), retryAfterMs: BULK_MIN_INTERVAL_MS } : {}),
        checkedAt,
      };
    }

    let verifiedIds = new Set();
    try {
      verifiedIds = deliveredConversationIds(await readMassConversations(request, session), previewValue.body, dispatchStart);
    } catch {
      verifiedIds = new Set();
    }
    const verified = planned.chunk.filter(row => row.conversationId && verifiedIds.has(row.conversationId));
    const unconfirmed = planned.chunk.length - verified.length;
    const acceptedCount = acceptedBefore + planned.already.length + verified.length;
    const failedCount = failedBefore + planned.failed.length;
    const pendingCount = planned.remaining.length;
    const nextBatches = (previewValue.bulkBatches ?? 0) + 1;
    if (pendingCount > 0) {
      const continuationConfirmationId = continuationPreview(previewValue, {
        licenseIds: planned.remaining.map(row => row.licenseId),
        bulkBatches: nextBatches,
        acceptedCount,
        failedCount,
      });
      return {
        state: "partial",
        recipientCount: originalRecipientCount,
        acceptedCount,
        failedCount,
        pendingCount,
        unconfirmedCount: unconfirmed,
        chunkSize: planned.chunk.length,
        nextChunkSize: bulkChunkSize(nextBatches),
        providerSentCount,
        continuationConfirmationId,
        retryAfterMs: BULK_MIN_INTERVAL_MS,
        checkedAt,
      };
    }
    return {
      state: unconfirmed === 0 && acceptedCount + failedCount === originalRecipientCount ? "verified" : "unconfirmed",
      recipientCount: originalRecipientCount,
      acceptedCount,
      failedCount,
      pendingCount: 0,
      unconfirmedCount: unconfirmed,
      chunkSize: planned.chunk.length,
      providerSentCount,
      checkedAt,
    };
  }

  // Community planning uses the same owned bound/leased audience and provider
  // restrictions. Four candidates per request leave room for fresh per-thread
  // reads. Cross-page duplicates are stopped by the durable recipient barrier.
  async function communityAudience(context, afterLicenseId = null) {
    if (afterLicenseId !== null && (typeof afterLicenseId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(afterLicenseId))) throw new ProviderError('COMMUNITY_CURSOR_INVALID', 400);
    const resolved = await resolveAudience(context, MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, { afterLicenseId });
    return { recipients: resolved.recipients, excluded: resolved.excluded, unresolved: resolved.audience.unresolvedLicenses, nextCursor: resolved.nextCursor,
      checked: resolved.audience.checkedLicenses, total: resolved.audience.boundLeasedLicenses };
  }
  async function communityAudienceForSession(session, afterLicenseId = null) {
    if (afterLicenseId !== null && (typeof afterLicenseId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(afterLicenseId))) throw new ProviderError('COMMUNITY_CURSOR_INVALID', 400);
    const resolved = await resolveAudience(null, MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, { afterLicenseId, session, internal: true });
    return { recipients: resolved.recipients, excluded: resolved.excluded, unresolved: resolved.audience.unresolvedLicenses, nextCursor: resolved.nextCursor,
      checked: resolved.audience.checkedLicenses, total: resolved.audience.boundLeasedLicenses };
  }

  function segmentFromResolved(resolved, audienceId) {
    return {
      audienceId,
      boundLeasedLicenses: resolved.audience.boundLeasedLicenses,
      eligibleRecipients: resolved.audience.eligibleLicenses,
      eligibleUlos: resolved.audience.eligibleUlos,
      maxRecipients,
      coverage: resolved.coverage,
      recipients: resolved.recipients.slice(0, maxRecipients),
      partial: resolved.partial,
    };
  }

  /** Portal mass RPC: one rate-limit slot, complete coverage for every segment. */
  async function massAudienceBundleForSession(session) {
    if (typeof readMassMessageRecipients !== "function") throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 503);
    limit(session);
    const optedIn = await readMessagingOptIn(session);
    if (optedIn !== true) throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
    const [rows, identities] = await Promise.all([
      readMassMessageRecipients(session),
      readLicenseIdentities(session),
    ]);
    if (!Array.isArray(identities)) throw new ProviderError("MESSAGING_BROADCAST_SOURCE_INVALID", 502);
    const bound = boundLeasedLicenseIdSet(identities);
    const bundle = buildBroadcastAudiencesFromMassRows(rows, { boundLicenseIds: bound, maxRecipients: massMaxRecipients });
    const segments = [];
    for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
      const segment = bundle.segments[audienceId];
      segments.push({
        audienceId,
        boundLeasedLicenses: segment.boundLeasedLicenses,
        checkedLicenses: segment.checkedLicenses,
        eligibleRecipients: segment.eligibleRecipients,
        eligibleUlos: segment.eligibleUlos,
        maxRecipients: segment.maxRecipients,
        coverage: segment.coverage,
      });
    }
    return {
      segments,
      members: bundle.members,
      sourceRowCount: bundle.sourceRowCount,
      boundLeasedTotal: bundle.boundLeasedTotal,
      checkedLicenses: bundle.checkedLicenses,
      massRows: rows,
      fetchedAt: new Date(now()).toISOString(),
    };
  }

  /** One broadcast rate-limit slot resolves every Grok-facing audience segment. */
  async function audienceBundle(context, { session } = {}) {
    const s = session ?? await currentSession(context);
    limit(s);
    const segments = [];
    const snapshots = [];
    for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
      const resolved = await resolveAudience(context, audienceId, null, { session: s, skipLimit: true });
      const snapshot = segmentFromResolved(resolved, audienceId);
      snapshots.push(snapshot);
      segments.push({
        audienceId: snapshot.audienceId,
        boundLeasedLicenses: snapshot.boundLeasedLicenses,
        eligibleRecipients: snapshot.eligibleRecipients,
        eligibleUlos: snapshot.eligibleUlos,
        maxRecipients: snapshot.maxRecipients,
        coverage: snapshot.coverage,
      });
    }
    return { segments, snapshots, fetchedAt: now() };
  }

  async function audienceBundleForSession(session) {
    return audienceBundle(null, { session });
  }

  /** One broadcast read: page bound/leased licenses for Grok-scale audience scans. */
  async function grokAudiencePageForSession(session, audienceId, afterLicenseId = null, selectedUloIds = []) {
    if (!MESSAGING_BROADCAST_AUDIENCES.includes(audienceId)) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    if (afterLicenseId !== null && (typeof afterLicenseId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(afterLicenseId))) {
      throw new ProviderError("COMMUNITY_CURSOR_INVALID", 400);
    }
    const selectedUlos = new Set(Array.isArray(selectedUloIds) ? selectedUloIds : []);
    limit(session);
    const resolved = await resolveAudience(null, audienceId, { afterLicenseId, session }, { session, skipLimit: true, selectedUlos });
    return {
      audienceId,
      recipients: resolved.recipients,
      nextCursor: resolved.nextCursor ?? null,
      boundLeasedLicenses: resolved.audience.boundLeasedLicenses,
      checkedThisPage: resolved.audience.checkedLicenses,
      eligibleUlos: selectedUlos.size,
      selectedUloIds: [...selectedUlos],
      complete: !resolved.nextCursor,
    };
  }

  return Object.freeze({
    audience, preview, confirm, communityAudience, communityAudienceForSession,
    audienceBundle, audienceBundleForSession, grokAudiencePageForSession, massAudienceBundleForSession,
  });
}
