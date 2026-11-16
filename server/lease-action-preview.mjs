import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";

export const LEASE_ACTION_PREVIEW_ROUTE = "/api/licenses/management/preview";
export const LEASE_ACTION_CONFIRM_ROUTE = "/api/licenses/management/confirm";
// Typed by the owner on confirm. A checkbox is not this phrase, and a missing
// or different value never reaches the provider.
export const END_LEASE_ACKNOWLEDGEMENT = "REVOKE LEASE";
const TTL_MS = 120000;
const MAX_PREVIEWS = 256;
const ACTION_COMMANDS = Object.freeze({
  end: "licenses.end-lease",
  extend: "lease.extension.extend",
  request: "lease.extension.request",
  settings: "licenses.save-settings",
});

function exact(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || keys.some(key => !Object.hasOwn(body, key))) {
    throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
  }
}

function target(body) {
  if (typeof body.licenseId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.licenseId) || !Number.isInteger(body.page) || body.page < 1 || body.page > 5001) {
    throw new ProviderError("LEASE_ACTION_TARGET_INVALID", 400);
  }
}

function confirmationRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
  const keys = Object.keys(body);
  const hasAcknowledgement = Object.hasOwn(body, "acknowledgement");
  if (hasAcknowledgement) {
    if (keys.length !== 2 || !Object.hasOwn(body, "confirmationId") || typeof body.acknowledgement !== "string") {
      throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
    }
  } else if (keys.length !== 1 || !Object.hasOwn(body, "confirmationId")) {
    throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
  }
  if (typeof body.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.confirmationId)) {
    throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 400);
  }
  return { confirmationId: body.confirmationId, acknowledgement: hasAcknowledgement ? body.acknowledgement : null };
}

function percentage(value, code) {
  if (!Number.isInteger(value) || value < 0 || value > 100) throw new ProviderError(code, 400);
  return value;
}

function duration(value, code = "LEASE_ACTION_DURATION_INVALID") {
  if (!Number.isInteger(value) || value < 1 || value > 12) throw new ProviderError(code, 400);
  return value;
}

export function parseLeaseActionPreview(body) {
  if (!body || typeof body !== "object" || typeof body.action !== "string") throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
  const action = body.action;
  if (!Object.hasOwn(ACTION_COMMANDS, action)) throw new ProviderError("LEASE_ACTION_INVALID", 400);
  const common = ["action", "licenseId", "page"];
  if (action === "end") {
    exact(body, common); target(body);
    return Object.freeze({ action, licenseId: body.licenseId, page: body.page });
  }
  if (action === "extend" || action === "request") {
    exact(body, [...common, "durationMonths"]); target(body);
    return Object.freeze({ action, licenseId: body.licenseId, page: body.page, durationMonths: duration(body.durationMonths) });
  }
  exact(body, [...common, "leaseDefaultDurationMonths", "leaseDefaultMinUptimePercentage", "leaseDefaultSharePercentage", "marketplaceOn"]); target(body);
  if (typeof body.marketplaceOn !== "boolean") throw new ProviderError("LEASE_ACTION_MARKETPLACE_INVALID", 400);
  return Object.freeze({
    action,
    licenseId: body.licenseId,
    page: body.page,
    leaseDefaultDurationMonths: duration(body.leaseDefaultDurationMonths, "LEASE_ACTION_SETTINGS_DURATION_INVALID"),
    leaseDefaultMinUptimePercentage: percentage(body.leaseDefaultMinUptimePercentage, "LEASE_ACTION_SETTINGS_UPTIME_INVALID"),
    leaseDefaultSharePercentage: percentage(body.leaseDefaultSharePercentage, "LEASE_ACTION_SETTINGS_SHARE_INVALID"),
    marketplaceOn: body.marketplaceOn,
  });
}

function addMonths(value, months) {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return null;
  // The provider's modal previews the expiry with Date.setMonth, whose
  // month-end overflow can land in the following month. Use the UTC form here
  // so this server-side preview stays deterministic across Worker isolates.
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString();
}

function beforeSnapshot(data) {
  return {
    isLeased: data.isLeased ?? null,
    leaseStartAt: data.lease?.startAt ?? null,
    leaseEndAt: data.lease?.endAt ?? null,
    sharePercentage: data.lease?.sharePercentage ?? null,
    minUptimePercentage: data.lease?.minUptimePercentage ?? null,
    settings: data.settings ? {
      leaseDefaultDurationMonths: data.settings.leaseDefaultDurationMonths,
      leaseDefaultMinUptimePercentage: data.settings.leaseDefaultMinUptimePercentage,
      leaseDefaultSharePercentage: data.settings.leaseDefaultSharePercentage,
      marketplaceOn: data.settings.marketplaceOn,
    } : null,
  };
}

function sameSnapshot(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameOwner(left, right) {
  return left?.subjectId === right?.subjectId
    && typeof left?.walletAddress === "string"
    && typeof right?.walletAddress === "string"
    && left.walletAddress.toLowerCase() === right.walletAddress.toLowerCase();
}

function afterSnapshot(data) {
  return beforeSnapshot(data);
}

function commandBody(selection) {
  if (selection.action === "end") return { licenseId: selection.licenseId };
  if (selection.action === "extend" || selection.action === "request") return { p_licenseId: selection.licenseId, p_durationMonths: selection.durationMonths };
  return {
    leaseDefaultDurationMonths: selection.leaseDefaultDurationMonths,
    leaseDefaultMinUptimePercentage: selection.leaseDefaultMinUptimePercentage,
    leaseDefaultSharePercentage: selection.leaseDefaultSharePercentage,
    licenseId: selection.licenseId,
    marketplaceOn: selection.marketplaceOn,
  };
}

function readbackVerified(selection, before, after, proposed = null) {
  if (!after) return false;
  // Identity `isLeased` stays false until a ULO binds. A fresh lease still has
  // a window, and that window is what a revoke has to clear. A flag that was
  // already false is not proof the lease is gone.
  if (selection.action === "end") return after.isLeased !== true && !after.leaseEndAt;
  // The current management read has no request-id or pending-request state,
  // so an extension request cannot be reported as committed from lease facts
  // alone. Keep this path review-only until that read contract is captured.
  if (selection.action === "request") return false;
  if (selection.action === "extend") {
    const previousEnd = before.leaseEndAt ? Date.parse(before.leaseEndAt) : NaN;
    const nextEnd = after.leaseEndAt ? Date.parse(after.leaseEndAt) : NaN;
    const expectedEnd = proposed?.tentativeLeaseEndAt ? Date.parse(proposed.tentativeLeaseEndAt) : NaN;
    return after.isLeased === true && Number.isFinite(previousEnd) && Number.isFinite(nextEnd)
      && Number.isFinite(expectedEnd) && nextEnd > previousEnd && nextEnd === expectedEnd;
  }
  return after.settings !== null
    && after.settings.leaseDefaultDurationMonths === selection.leaseDefaultDurationMonths
    && after.settings.leaseDefaultMinUptimePercentage === selection.leaseDefaultMinUptimePercentage
    && after.settings.leaseDefaultSharePercentage === selection.leaseDefaultSharePercentage
    && after.settings.marketplaceOn === selection.marketplaceOn;
}

function proposedSnapshot(selection, before, nowMs = Date.now()) {
  if (selection.action === "end") {
    // A second revoke of a lease the owner read already shows as ended does
    // not call the provider again.
    if (before.isLeased !== true && !before.leaseEndAt) return { operation: "end-lease-already-absent" };
    if (!before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
    return { operation: "end-lease" };
  }
  if (selection.action === "extend" || selection.action === "request") {
    if (before.isLeased !== true || !before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
    if (selection.action === "extend" && (!Number.isFinite(Date.parse(before.leaseEndAt)) || Date.parse(before.leaseEndAt) <= nowMs)) throw new ProviderError("LEASE_EXPIRED", 409);
    return selection.action === "request"
      ? { operation: "request-lease-extension", requestedDurationMonths: selection.durationMonths }
      : { operation: "extend-lease", additionalDurationMonths: selection.durationMonths, tentativeLeaseEndAt: addMonths(before.leaseEndAt, selection.durationMonths) };
  }
  if (!before.settings) throw new ProviderError("LEASE_SETTINGS_UNAVAILABLE", 503);
  return {
    operation: "update-future-lease-defaults",
    leaseDefaultDurationMonths: selection.leaseDefaultDurationMonths,
    leaseDefaultMinUptimePercentage: selection.leaseDefaultMinUptimePercentage,
    leaseDefaultSharePercentage: selection.leaseDefaultSharePercentage,
    marketplaceOn: selection.marketplaceOn,
  };
}

export function createLeaseActionPreviews({ sessions, readManagement, request, extensionStore = null, liveAccepted = false, endLeaseLiveAccepted = false, settingsDefaultsLabel = false, assertTenantOwner = null, onLeaseEnded = null, now = Date.now }) {
  const previews = new Map();
  const busy = new Set();
  // An end whose readback did not show the lease gone. A later confirm in this
  // isolate must not send `licenses_end_license_lease` again.
  const revokeUnconfirmed = new Set();
  async function noteEndedLease(session, licenseId, row) {
    if (typeof onLeaseEnded !== "function") return;
    try { await onLeaseEnded({ session, licenseId, row }); }
    catch { /* Pool release and the audit row must not change the provider result. */ }
  }
  function cleanup() {
    for (const [id, value] of previews) if (value.expires <= now()) previews.delete(id);
  }
  async function ownerMayEnd(session) {
    if (typeof assertTenantOwner !== "function") return false;
    try {
      await assertTenantOwner(session);
      return true;
    } catch (error) {
      if (error?.code === "LEASE_OWNER_REQUIRED") return false;
      throw error;
    }
  }
  function endSubmissionArmed() {
    return endLeaseLiveAccepted === true || liveAccepted === true;
  }
  return {
    async run(context, body) {
      cleanup();
      const session = await sessions.requireSession(context);
      const selection = parseLeaseActionPreview(body);
      if (selection.action === "extend" && !extensionStore) throw new ProviderError("LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", 503);
      if (previews.size >= MAX_PREVIEWS) throw new ProviderError("LEASE_ACTION_PREVIEW_CAPACITY", 429);
      const management = await readManagement(context, selection);
      if (!management || management.state !== "ok" || !management.data || management.data.licenseId !== selection.licenseId) {
        throw new ProviderError("LEASE_ACTION_DATA_UNAVAILABLE", 503);
      }
      if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      const before = beforeSnapshot(management.data);
      const proposed = proposedSnapshot(selection, before, now());
      const command = getLeaseWriteCommand(ACTION_COMMANDS[selection.action]);
      if (!command) throw new ProviderError("LEASE_ACTION_CONTRACT_MISSING", 500);
      const submittable = selection.action === "end"
        ? command.liveAccepted === true && endSubmissionArmed() && await ownerMayEnd(session)
        : liveAccepted === true && command.liveAccepted === true;
      const confirmationId = randomBytes(32).toString("base64url");
      const expires = now() + TTL_MS;
      if (selection.action === "extend") {
        try {
          await extensionStore.createPreview({ confirmationId, session, selection, before, proposed, expiresAt: expires, now: now() });
        } catch (error) {
          if (error?.code && error?.status) throw error;
          throw new ProviderError("LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", 503);
        }
      } else previews.set(confirmationId, { session, selection, before, proposed, expires });
      return {
        state: "preview",
        confirmationId,
        action: selection.action,
        licenseId: selection.licenseId,
        before,
        proposed,
        expiresAt: new Date(expires).toISOString(),
        confirmationRequired: command.confirmationRequired,
        readbackRequired: command.readbackRequired,
        // End-lease can be armed in production by `endLeaseLiveAccepted` (the
        // deployment's `UNETWORK_LIVE_MUTATIONS=1`) for the tenant owner only.
        // Every other command stays on the loopback `liveAccepted` gate, and a
        // review-only command stays false even when a deployment flag is on.
        liveAccepted: submittable,
        ...(settingsDefaultsLabel && selection.action === "settings" ? { scope: "future defaults only" } : {}),
        ...(selection.action === "extend" ? { providerFinancials: { price: "not-reported", sideEffects: "unverified" } } : {}),
      };
    },
    async confirm(context, body) {
      cleanup();
      const session = await sessions.requireSession(context);
      const parsed = confirmationRequest(body);
      const preview = previews.get(parsed.confirmationId);
      if (!preview) {
        if (parsed.acknowledgement !== null) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
        if (!extensionStore) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
        let claimed;
        try { claimed = await extensionStore.claim({ confirmationId: parsed.confirmationId, session, now: now() }); }
        catch { throw new ProviderError("LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", 503); }
        if (claimed.state === "replay") return claimed.result;
        if (claimed.state === "in-progress") throw new ProviderError("LEASE_ACTION_IN_PROGRESS", 409);
        if (["expired", "rejected", "missing"].includes(claimed.state)) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
        if (claimed.state !== "claimed") throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
        const extensionPreview = { selection: claimed.selection, before: claimed.before, proposed: claimed.proposed };
        const attemptNonce = claimed.attemptNonce;
        const extensionCommand = getLeaseWriteCommand(ACTION_COMMANDS.extend);
        const rejectWithoutWrite = async () => {
          try { await extensionStore.reject({ confirmationId: parsed.confirmationId, session, now: now() }); } catch { /* preserve the lock if durable state cannot be changed */ }
        };
        if (!extensionCommand || extensionCommand.liveAccepted !== true || liveAccepted !== true) {
          await rejectWithoutWrite();
          throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
        }
        let writeSession;
        try {
          const current = await readManagement(context, extensionPreview.selection);
          if (!current || current.state !== "ok" || !current.data || current.data.licenseId !== extensionPreview.selection.licenseId) throw new ProviderError("LEASE_ACTION_DATA_UNAVAILABLE", 503);
          const currentBefore = beforeSnapshot(current.data);
          if (!sameSnapshot(currentBefore, extensionPreview.before)) throw new ProviderError("LEASE_ACTION_CHANGED_SINCE_PREVIEW", 409);
          writeSession = await sessions.requireSession(context);
          if (!sameOwner(writeSession, session)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
          if (!Number.isFinite(Date.parse(currentBefore.leaseEndAt ?? "")) || Date.parse(currentBefore.leaseEndAt) <= now()) throw new ProviderError("LEASE_EXPIRED", 409);
        } catch (error) {
          await rejectWithoutWrite();
          throw error;
        }

        let submitting;
        try {
          submitting = await extensionStore.beginSubmit({ confirmationId: parsed.confirmationId, session: writeSession, attemptNonce, now: now() });
        } catch {
          // The durable update may have committed even if its response was
          // lost. No provider request has started on this path, so the nonce
          // lets us safely cancel that just-created submit fence; if it did
          // not commit, fall back to rejecting the recoverable preflight.
          try { await extensionStore.cancelBeforeRequest({ confirmationId: parsed.confirmationId, session: writeSession, attemptNonce, now: now() }); } catch { /* keep any uncertain durable fence closed */ }
          await rejectWithoutWrite();
          throw new ProviderError("LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", 503);
        }
        if (!submitting) {
          await rejectWithoutWrite();
          if (Date.parse(extensionPreview.before.leaseEndAt) <= now()) throw new ProviderError("LEASE_EXPIRED", 409);
          throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
        }
        // D1 checks both the preview TTL and the stored lease-end time as part
        // of the durable submit claim. Recheck after that await so a lease that
        // expires during session refresh or database latency is never sent.
        if (Date.parse(extensionPreview.before.leaseEndAt) <= now()) {
          try { await extensionStore.cancelBeforeRequest({ confirmationId: parsed.confirmationId, session: writeSession, attemptNonce, now: now() }); } catch { /* retain the lock if durable cancellation fails */ }
          throw new ProviderError("LEASE_EXPIRED", 409);
        }

        // The captured client method has no idempotency argument and returns
        // no authoritative updated row, so submit once and let a fresh owned
        // read establish the result.
        try {
          await request(extensionCommand.path, { method: extensionCommand.method, accessToken: writeSession.accessToken, body: commandBody(extensionPreview.selection) });
        } catch {
          // A lost or rejected response is ambiguous. Never retry the RPC.
        }
        let after = null;
        try {
          const reread = await readManagement(context, extensionPreview.selection);
          if (reread?.state === "ok" && reread.data?.licenseId === extensionPreview.selection.licenseId) after = afterSnapshot(reread.data);
        } catch {
          // No false success when the readback is unavailable.
        }
        const result = readbackVerified(extensionPreview.selection, extensionPreview.before, after, extensionPreview.proposed)
          ? { state: "verified", action: "extend", licenseId: extensionPreview.selection.licenseId, before: extensionPreview.before, after, checkedAt: new Date(now()).toISOString() }
          : { state: "unconfirmed", action: "extend", licenseId: extensionPreview.selection.licenseId, before: extensionPreview.before, after, checkedAt: new Date(now()).toISOString() };
        try {
          await extensionStore.finish({ confirmationId: parsed.confirmationId, session: writeSession, status: result.state, result, now: now() });
        } catch {
          // Keep `processing` durable if persisting the result fails; a replay
          // can then never make a second provider attempt.
          throw new ProviderError("LEASE_ACTION_RESULT_UNAVAILABLE", 503);
        }
        return result;
      }
      if (!preview || preview.session !== session || preview.expires <= now()) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
      if (preview.selection.action === "end") {
        if (parsed.acknowledgement !== END_LEASE_ACKNOWLEDGEMENT) throw new ProviderError("LEASE_REVOKE_ACK_REQUIRED", 400);
        if (typeof assertTenantOwner !== "function") throw new ProviderError("LEASE_OWNER_REQUIRED", 403);
        await assertTenantOwner(session);
      } else if (parsed.acknowledgement !== null) {
        throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
      }
      previews.delete(parsed.confirmationId);
      const command = getLeaseWriteCommand(ACTION_COMMANDS[preview.selection.action]);
      const accepted = preview.selection.action === "end" ? endSubmissionArmed() : liveAccepted === true;
      if (!command || command.liveAccepted !== true || accepted !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
      if (busy.has(preview.selection.licenseId)) throw new ProviderError("LEASE_ACTION_IN_PROGRESS", 409);
      busy.add(preview.selection.licenseId);
      try {
        const current = await readManagement(context, preview.selection);
        if (!current || current.state !== "ok" || !current.data || current.data.licenseId !== preview.selection.licenseId) throw new ProviderError("LEASE_ACTION_DATA_UNAVAILABLE", 503);
        const currentBefore = beforeSnapshot(current.data);
        if (!sameSnapshot(currentBefore, preview.before)) throw new ProviderError("LEASE_ACTION_CHANGED_SINCE_PREVIEW", 409);
        if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);

        const licenseId = preview.selection.licenseId;
        if (preview.selection.action === "end" && currentBefore.isLeased !== true && !currentBefore.leaseEndAt) {
          await noteEndedLease(session, licenseId, current.data);
          return { state: "verified", action: "end", licenseId, before: preview.before, after: currentBefore, checkedAt: new Date(now()).toISOString() };
        }
        if (preview.selection.action === "end" && revokeUnconfirmed.has(licenseId)) throw new ProviderError("LEASE_REVOKE_UNCONFIRMED", 409);

        // One upstream attempt only. A lost response may have committed, so
        // the follow-up read is the sole source of truth.
        if (preview.selection.action === "end") revokeUnconfirmed.add(licenseId);
        try {
          await request(command.path, { method: command.method, accessToken: session.accessToken, body: commandBody(preview.selection) });
        } catch {
          // Continue to read back without retrying. The result is verified only
          // when the account-scoped state proves the requested transition.
        }
        let after = null;
        let rereadRow = null;
        try {
          const reread = await readManagement(context, preview.selection);
          if (reread?.state === "ok" && reread.data?.licenseId === licenseId) {
            after = afterSnapshot(reread.data);
            rereadRow = reread.data;
          }
        } catch {
          // No false success when the readback is unavailable.
        }
        if (readbackVerified(preview.selection, preview.before, after)) {
          if (preview.selection.action === "end") revokeUnconfirmed.delete(licenseId);
          if (preview.selection.action === "end") await noteEndedLease(session, licenseId, rereadRow);
          return { state: "verified", action: preview.selection.action, licenseId, before: preview.before, after, checkedAt: new Date(now()).toISOString(), ...(settingsDefaultsLabel && preview.selection.action === "settings" ? { scope: "future defaults only" } : {}) };
        }
        return { state: "unconfirmed", action: preview.selection.action, licenseId, before: preview.before, after, checkedAt: new Date(now()).toISOString(), ...(settingsDefaultsLabel && preview.selection.action === "settings" ? { scope: "future defaults only" } : {}) };
      } finally {
        busy.delete(preview.selection.licenseId);
      }
    },
  };
}
