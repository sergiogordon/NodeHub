import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";

export const LEASE_ACTION_PREVIEW_ROUTE = "/api/licenses/management/preview";
export const LEASE_ACTION_CONFIRM_ROUTE = "/api/licenses/management/confirm";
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
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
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

function readbackVerified(selection, before, after) {
  if (!after) return false;
  if (selection.action === "end") return after.isLeased === false;
  // The current management read has no request-id or pending-request state,
  // so an extension request cannot be reported as committed from lease facts
  // alone. Keep this path review-only until that read contract is captured.
  if (selection.action === "request") return false;
  if (selection.action === "extend") {
    const previousEnd = before.leaseEndAt ? Date.parse(before.leaseEndAt) : NaN;
    const nextEnd = after.leaseEndAt ? Date.parse(after.leaseEndAt) : NaN;
    return after.isLeased === true && Number.isFinite(previousEnd) && Number.isFinite(nextEnd) && nextEnd > previousEnd;
  }
  return after.settings !== null
    && after.settings.leaseDefaultDurationMonths === selection.leaseDefaultDurationMonths
    && after.settings.leaseDefaultMinUptimePercentage === selection.leaseDefaultMinUptimePercentage
    && after.settings.leaseDefaultSharePercentage === selection.leaseDefaultSharePercentage
    && after.settings.marketplaceOn === selection.marketplaceOn;
}

function proposedSnapshot(selection, before) {
  if (selection.action === "end") {
    if (before.isLeased !== true || !before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
    return { operation: "end-lease" };
  }
  if (selection.action === "extend" || selection.action === "request") {
    if (before.isLeased !== true || !before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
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

export function createLeaseActionPreviews({ sessions, readManagement, request, liveAccepted = false, now = Date.now }) {
  const previews = new Map();
  const busy = new Set();
  function cleanup() {
    for (const [id, value] of previews) if (value.expires <= now()) previews.delete(id);
  }
  return {
    async run(context, body) {
      cleanup();
      const session = await sessions.requireSession(context);
      const selection = parseLeaseActionPreview(body);
      if (previews.size >= MAX_PREVIEWS) throw new ProviderError("LEASE_ACTION_PREVIEW_CAPACITY", 429);
      const management = await readManagement(context, selection);
      if (!management || management.state !== "ok" || !management.data || management.data.licenseId !== selection.licenseId) {
        throw new ProviderError("LEASE_ACTION_DATA_UNAVAILABLE", 503);
      }
      if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      const before = beforeSnapshot(management.data);
      const proposed = proposedSnapshot(selection, before);
      const command = getLeaseWriteCommand(ACTION_COMMANDS[selection.action]);
      if (!command) throw new ProviderError("LEASE_ACTION_CONTRACT_MISSING", 500);
      const confirmationId = randomBytes(32).toString("base64url");
      const expires = now() + TTL_MS;
      previews.set(confirmationId, { session, selection, before, proposed, expires });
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
        // A preview is submittable only when the deployment opted in *and* the
        // command itself carries source-controlled approval. Review-only
        // commands (end/extend/request) stay false even when the deployment
        // enables the approved settings command.
        liveAccepted: liveAccepted === true && command.liveAccepted === true,
      };
    },
    async confirm(context, body) {
      cleanup();
      const session = await sessions.requireSession(context);
      exact(body, ["confirmationId"]);
      if (typeof body.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.confirmationId)) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 400);
      const preview = previews.get(body.confirmationId);
      if (!preview || preview.session !== session || preview.expires <= now()) throw new ProviderError("LEASE_ACTION_CONFIRMATION_INVALID", 409);
      previews.delete(body.confirmationId);
      const command = getLeaseWriteCommand(ACTION_COMMANDS[preview.selection.action]);
      if (!command || command.liveAccepted !== true || liveAccepted !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
      if (busy.has(preview.selection.licenseId)) throw new ProviderError("LEASE_ACTION_IN_PROGRESS", 409);
      busy.add(preview.selection.licenseId);
      try {
        const current = await readManagement(context, preview.selection);
        if (!current || current.state !== "ok" || !current.data || current.data.licenseId !== preview.selection.licenseId) throw new ProviderError("LEASE_ACTION_DATA_UNAVAILABLE", 503);
        const currentBefore = beforeSnapshot(current.data);
        if (!sameSnapshot(currentBefore, preview.before)) throw new ProviderError("LEASE_ACTION_CHANGED_SINCE_PREVIEW", 409);
        if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);

        // One upstream attempt only. A lost response may have committed, so
        // the follow-up read is the sole source of truth.
        try {
          await request(command.path, { method: command.method, accessToken: session.accessToken, body: commandBody(preview.selection) });
        } catch {
          // Continue to read back without retrying. The result is verified only
          // when the account-scoped state proves the requested transition.
        }
        let after = null;
        try {
          const reread = await readManagement(context, preview.selection);
          if (reread?.state === "ok" && reread.data?.licenseId === preview.selection.licenseId) after = afterSnapshot(reread.data);
        } catch {
          // No false success when the readback is unavailable.
        }
        if (readbackVerified(preview.selection, preview.before, after)) {
          return { state: "verified", action: preview.selection.action, licenseId: preview.selection.licenseId, before: preview.before, after, checkedAt: new Date(now()).toISOString() };
        }
        return { state: "unconfirmed", action: preview.selection.action, licenseId: preview.selection.licenseId, before: preview.before, after, checkedAt: new Date(now()).toISOString() };
      } finally {
        busy.delete(preview.selection.licenseId);
      }
    },
  };
}
