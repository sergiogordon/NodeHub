import { ProviderError } from "./provider-http.mjs";

/**
 * Bounded license-group adapter.
 *
 * The provider exposes `license_groups_get_all` for the account's groups and
 * `license_group_members_add_bulk` / `license_group_members_toggle` for
 * membership. The read is what the group picker needs, so it is served through
 * an owned, session-derived read with a projection that drops the group's
 * license ID list: the console shows a count, and the membership list stays
 * inside the provider.
 *
 * The write is inert. `LICENSE_GROUP_WRITE_APPROVED` is false and an
 * environment flag alone cannot reach the provider, exactly like
 * `LICENSE_PASS_WRITE_APPROVED`. What this module does own, and what can be
 * verified without a live write, is the part before the call: an exact body, a
 * bounded membership batch, and an ownership check that refuses a license ID
 * the session's account does not own before any request is made.
 */

export const LICENSE_GROUP_ROUTES = new Set(["/api/licenses/groups/list", "/api/licenses/groups/membership"]);

export const LICENSE_GROUP_READ_SOURCE = Object.freeze({
  id: "licenses.groups",
  origin: "api",
  path: "/functions/v1/license_groups_get_all",
  method: "POST",
  readOnly: true,
  requestShape: "empty body",
});

/**
 * Source-observed only. The body shape is not captured, so the command stays
 * `liveAccepted: false` and no path in this module can reach it.
 */
export const LICENSE_GROUP_MEMBERSHIP_COMMAND = Object.freeze({
  id: "license.group-members.add-bulk",
  path: "/rest/v1/rpc/license_group_members_add_bulk",
  method: "POST",
  bodyKeys: Object.freeze(["groupId", "licenseIds"]),
  confirmationRequired: true,
  readbackRequired: true,
  liveAccepted: false,
});

/** Source-controlled approval. Stays false until the write contract is accepted. */
export const LICENSE_GROUP_WRITE_APPROVED = false;

export function licenseGroupWriteGate({ approved = LICENSE_GROUP_WRITE_APPROVED, env = {} } = {}) {
  if (approved !== true) return Object.freeze({ enabled: false, reason: "WRITE_NOT_APPROVED" });
  // Both gates, on every command: the deployment intent flag is not a
  // substitute for flipping the source-controlled approval on the command.
  if (LICENSE_GROUP_MEMBERSHIP_COMMAND.liveAccepted !== true) return Object.freeze({ enabled: false, reason: "WRITE_NOT_APPROVED" });
  if (env.UNETWORK_LIVE_MUTATIONS !== "1") return Object.freeze({ enabled: false, reason: "LIVE_MUTATIONS_NOT_OPTED_IN" });
  return Object.freeze({ enabled: true, reason: "ENABLED" });
}

export const MAX_LICENSE_GROUPS = 500;
export const MAX_GROUP_MEMBERSHIP_LICENSES = 100;
export const MAX_GROUP_NAME_LENGTH = 80;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * One provider group reduced to the operator-visible projection. `licenseIds`
 * and nested `licenses` are dropped: the console reads a count, and the
 * membership list stays a provider fact rather than a dashboard contract.
 */
export function normalizeLicenseGroup(entry) {
  if (!record(entry)) return null;
  const id = typeof entry.id === "string" && LICENSE_ID.test(entry.id) ? entry.id : null;
  const name = typeof entry.name === "string" && entry.name.length > 0 && entry.name.length <= MAX_GROUP_NAME_LENGTH && !/[\u0000-\u001f\u007f]/.test(entry.name) ? entry.name : null;
  if (!id || !name) return null;
  const rawCount = entry.licenseCount;
  const licenseCount = Number.isSafeInteger(rawCount) && rawCount >= 0 ? rawCount : Array.isArray(entry.licenseIds) ? entry.licenseIds.length : 0;
  return Object.freeze({ id, name, licenseCount });
}

/**
 * Project the provider payload. The live shape was not captured, so both an
 * array and a `{ groups: [...] }` wrapper are accepted; anything else is an
 * invalid response rather than a silent empty list.
 */
export function projectLicenseGroups(payload) {
  const list = Array.isArray(payload) ? payload : record(payload) && Array.isArray(payload.groups) ? payload.groups : null;
  if (list === null) throw new ProviderError("LICENSE_GROUP_RESPONSE_INVALID", 502);
  if (list.length > MAX_LICENSE_GROUPS) throw new ProviderError("LICENSE_GROUP_RESPONSE_TOO_LARGE", 502);
  return list.map(normalizeLicenseGroup).filter(group => group !== null);
}

export function normalizeMembershipLicenseIds(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_GROUP_MEMBERSHIP_LICENSES) throw new ProviderError("LICENSE_GROUP_MEMBERSHIP_INVALID", 400);
  const unique = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || !LICENSE_ID.test(entry)) throw new ProviderError("LICENSE_GROUP_MEMBERSHIP_INVALID", 400);
    if (seen.has(entry)) continue;
    seen.add(entry);
    unique.push(entry);
  }
  return unique;
}

export function normalizeGroupId(value) {
  if (typeof value !== "string" || !LICENSE_ID.test(value)) throw new ProviderError("LICENSE_GROUP_TARGET_INVALID", 400);
  return value;
}

/**
 * Ownership is checked from the account's own ID set before a membership write
 * is even considered. A group may not be used to add a license the session does
 * not own, and the refusal happens before any provider request.
 */
export function assertOwnedLicenseIds(ownedIds, licenseIds) {
  const owned = ownedIds instanceof Set ? ownedIds : new Set(ownedIds);
  for (const licenseId of licenseIds) {
    if (!owned.has(licenseId)) throw new ProviderError("LICENSE_OWNER_UNVERIFIED", 403);
  }
  return true;
}

/**
 * The whole membership decision, minus the request: owned IDs in, a blocked or
 * approved result out. Kept pure so the ownership check and the write gate are
 * verifiable without a session or a provider. The gate is checked before
 * ownership so a blocked write costs no per-license provider read.
 */
export function evaluateGroupMembershipWrite({ ownedIds, licenseIds, gate = licenseGroupWriteGate() } = {}) {
  const ids = normalizeMembershipLicenseIds(licenseIds);
  if (gate?.enabled !== true) return Object.freeze({ state: "blocked", reason: gate?.reason ?? "WRITE_NOT_APPROVED", licenseIds: Object.freeze([...ids]) });
  assertOwnedLicenseIds(ownedIds, ids);
  return Object.freeze({ state: "approved", command: LICENSE_GROUP_MEMBERSHIP_COMMAND.id, licenseIds: Object.freeze([...ids]) });
}

export function createLicenseGroupCommands({ sessions, readOwnedLicense, readGroups, request, now = Date.now, gate = licenseGroupWriteGate() }) {
  const limits = new WeakMap();
  function limit(session) {
    const rate = limits.get(session);
    if (!rate || rate.until <= now()) limits.set(session, { count: 1, until: now() + 60000 });
    else if (++rate.count > 30) throw new ProviderError("LICENSE_GROUP_RATE_LIMITED", 429);
  }
  return {
    async run(path, context, body) {
      const session = await sessions.requireSession(context);
      limit(session);
      if (path === "/api/licenses/groups/list") {
        if (body !== undefined && body !== null && (!record(body) || Object.keys(body).length !== 0)) throw new ProviderError("LICENSE_GROUP_REQUEST_INVALID", 400);
        const payload = readGroups ? await readGroups(session) : await request(LICENSE_GROUP_READ_SOURCE.path, { method: LICENSE_GROUP_READ_SOURCE.method, accessToken: session.accessToken, body: {} });
        return { groups: projectLicenseGroups(payload), observedAt: new Date(now()).toISOString() };
      }
      if (path !== "/api/licenses/groups/membership") throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
      if (!record(body) || Object.keys(body).sort().join(",") !== "groupId,licenseIds") throw new ProviderError("LICENSE_GROUP_REQUEST_INVALID", 400);
      const groupId = normalizeGroupId(body.groupId);
      const licenseIds = normalizeMembershipLicenseIds(body.licenseIds);
      // The gate is checked first: in the shipped build the refusal happens
      // before any per-license provider read, so a blocked write costs nothing.
      if (gate.enabled !== true || LICENSE_GROUP_MEMBERSHIP_COMMAND.liveAccepted !== true) throw new ProviderError("GROUP_WRITE_NOT_APPROVED", 503);
      // Ownership is established from the account's own rows, one license at a
      // time, so a requested ID outside the session's account is refused before
      // the provider is reached.
      const owned = new Set();
      for (const licenseId of licenseIds) {
        const row = await readOwnedLicense(session, { licenseId });
        owned.add(row.id);
      }
      const decision = evaluateGroupMembershipWrite({ ownedIds: owned, licenseIds, gate });
      if (decision.state !== "approved") throw new ProviderError("GROUP_WRITE_NOT_APPROVED", 503);
      // Reachable only after both gates open. Exactly one attempt; a 2xx is not
      // treated as proof that membership changed, and no retry is issued.
      try { await request(LICENSE_GROUP_MEMBERSHIP_COMMAND.path, { method: LICENSE_GROUP_MEMBERSHIP_COMMAND.method, accessToken: session.accessToken, body: { groupId, licenseIds } }); }
      catch { /* Even a lost response may have committed; never retry a write. */ }
      return { state: "unconfirmed", groupId, licenseIds };
    },
  };
}
