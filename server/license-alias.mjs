import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

export const ALIAS_ROUTES = new Set(["/api/licenses/alias/preview", "/api/licenses/alias/confirm", "/api/licenses/alias/status"]);
// Source-controlled approval (2026-09-22). The alias command is accepted for
// live use: the body is source-observed, the route is owner-scoped, and the
// confirmation path makes exactly one attempt followed by a fresh owned
// readback, so a rename is reported as `verified` only when the new alias reads
// back. `UNETWORK_LIVE_MUTATIONS=1` remains a second, independent gate at the
// deployment boundary.
export const ALIAS_COMMAND_CONTRACT = Object.freeze({ id: "licenses.update-alias", path: "/rest/v1/rpc/licenses_update_license_alias", method: "POST", maxLength: 24, confirmationRequired: true, readbackRequired: true, liveAccepted: true });
const TTL = 120000;
function exact(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || keys.some(k => !Object.hasOwn(body, k))) throw new ProviderError("ALIAS_REQUEST_INVALID", 400);
}
function target(body) {
  if (typeof body.licenseId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.licenseId) || !Number.isInteger(body.page) || body.page < 1 || body.page > 5001) throw new ProviderError("ALIAS_TARGET_INVALID", 400);
}
export function normalizeAlias(alias) {
  // The shipped portal input uses JS slice(0, 24), then trims on save.
  if (typeof alias !== "string" || alias.length > 24 || /[\u0000-\u001f\u007f]/.test(alias)) throw new ProviderError("ALIAS_VALUE_INVALID", 400);
  return alias.trim();
}

export function createAliasCommands({ sessions, readOwnedLicense, request, now = Date.now, commandContract = ALIAS_COMMAND_CONTRACT, invalidateLicenseDirectory }) {
  const previews = new Map();
  const busy = new Set();
  const limits = new WeakMap();
  function limit(session) {
    for (const [id, value] of previews) if (value.expires <= now()) previews.delete(id);
    const rate = limits.get(session);
    if (!rate || rate.until <= now()) limits.set(session, { count: 1, until: now() + 60000 });
    else if (++rate.count > 15) throw new ProviderError("ALIAS_RATE_LIMITED", 429);
  }
  async function owned(session, context, selection) {
    const row = await readOwnedLicense(session, selection);
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    return row;
  }
  return { async run(path, context, body) {
    const session = await sessions.requireSession(context);
    limit(session);
    if (path === "/api/licenses/alias/status") {
      exact(body, ["licenseId", "page"]); target(body);
      const row = await owned(session, context, body);
      return { licenseId: row.id, alias: row.alias ?? "", state: "current", checkedAt: new Date(now()).toISOString() };
    }
    if (path === "/api/licenses/alias/preview") {
      exact(body, ["licenseId", "page", "alias"]); target(body);
      const alias = normalizeAlias(body.alias);
      const row = await owned(session, context, body);
      if ((row.alias ?? "") === alias) throw new ProviderError("ALIAS_UNCHANGED", 409);
      for (const [id, value] of previews) if (value.session === session && value.licenseId === row.id) previews.delete(id);
      if (previews.size >= 256) throw new ProviderError("ALIAS_CAPACITY", 429);
      const confirmationId = randomBytes(32).toString("base64url");
      const value = { session, licenseId: row.id, page: body.page, before: row.alias ?? "", after: alias, expires: now() + TTL };
      previews.set(confirmationId, value);
      return { confirmationId, licenseId: row.id, before: value.before, after: alias, expiresAt: new Date(value.expires).toISOString(), liveAccepted: commandContract.liveAccepted === true };
    }
    if (path !== "/api/licenses/alias/confirm") throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
    // A source-derived RPC shape is not permission to mutate a real account.
    // Keep confirmation fail-closed until the command has explicit live
    // acceptance for authorization, side effects, idempotency, and readback.
    if (commandContract.liveAccepted !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
    exact(body, ["confirmationId"]);
    if (typeof body.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.confirmationId)) throw new ProviderError("ALIAS_CONFIRMATION_INVALID", 400);
    const preview = previews.get(body.confirmationId);
    if (!preview || preview.session !== session || preview.expires <= now()) throw new ProviderError("ALIAS_CONFIRMATION_INVALID", 409);
    previews.delete(body.confirmationId); // consume before any asynchronous check/write
    if (busy.has(preview.licenseId)) throw new ProviderError("ALIAS_CHANGE_IN_PROGRESS", 409);
    busy.add(preview.licenseId);
    try {
      const row = await owned(session, context, preview);
      if ((row.alias ?? "") !== preview.before) throw new ProviderError("ALIAS_CHANGED_SINCE_PREVIEW", 409);
      if (preview.expires <= now()) throw new ProviderError("ALIAS_CONFIRMATION_INVALID", 409);
      // Exactly one attempt. An RPC 2xx can still mean no row was updated;
      // only the subsequent owned read establishes the requested result.
      try { await request(commandContract.path, { method: commandContract.method, accessToken: session.accessToken, body: { alias: preview.after, licenseId: preview.licenseId } }); }
      catch { /* Even a lost response may have committed; read back, never retry. */ }
      // The directory is a read cache, not an authorization source. Invalidate
      // it after the one write attempt so a verified rename is searchable
      // immediately, including when the provider response was ambiguous.
      try { await invalidateLicenseDirectory?.(session); } catch { /* Cache invalidation must not skip the mandatory readback. */ }
      try {
        const after = await owned(session, context, preview);
        if ((after.alias ?? "") === preview.after) return { state: "verified", licenseId: preview.licenseId, alias: preview.after, checkedAt: new Date(now()).toISOString() };
      } catch { /* No false success when readback or the session is unavailable. */ }
      return { state: "unconfirmed", licenseId: preview.licenseId };
    } finally { busy.delete(preview.licenseId); }
  } };
}
