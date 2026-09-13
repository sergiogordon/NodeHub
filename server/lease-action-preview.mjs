import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";

export const LEASE_ACTION_PREVIEW_ROUTE = "/api/licenses/management/preview";
const TTL_MS = 120000;
const MAX_PREVIEWS = 256;
const ACTION_COMMANDS = Object.freeze({
  end: "licenses.end-lease",
  extend: "lease.extension.extend",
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
  if (action === "extend") {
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

function proposedSnapshot(selection, before) {
  if (selection.action === "end") {
    if (before.isLeased !== true || !before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
    return { operation: "end-lease" };
  }
  if (selection.action === "extend") {
    if (before.isLeased !== true || !before.leaseEndAt) throw new ProviderError("LEASE_NOT_ACTIVE_OR_UNREPORTED", 409);
    return { operation: "extend-lease", additionalDurationMonths: selection.durationMonths, tentativeLeaseEndAt: addMonths(before.leaseEndAt, selection.durationMonths) };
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

export function createLeaseActionPreviews({ sessions, readManagement, now = Date.now }) {
  const previews = new Map();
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
        liveAccepted: command.liveAccepted,
      };
    },
  };
}
