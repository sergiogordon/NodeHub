import { ProviderError } from "./provider-http.mjs";

export const ACCOUNT_SETTINGS_ROUTE = "/api/account/settings";
export const ACCOUNT_SETTINGS_COMMAND = Object.freeze({
  id: "wallet.settings-save", path: "/rest/v1/rpc/wallet_settings_save", method: "POST",
  confirmationRequired: true, readbackRequired: true, liveAccepted: true,
});
const KEYS = Object.freeze(["licenseLeaseDefaultSharePercentage", "licenseLeaseDefaultDurationMonths", "licenseLeaseDefaultMinUptimePercentage", "licenseMarketplaceOn"]);

function exact(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw new ProviderError("ACCOUNT_SETTINGS_REQUEST_INVALID", 400);
}
export function parseAccountSettings(value) {
  exact(value, KEYS);
  for (const key of KEYS.slice(0, 3)) {
    const min = key === "licenseLeaseDefaultDurationMonths" ? 1 : 0;
    const max = key === "licenseLeaseDefaultDurationMonths" ? 12 : 100;
    if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new ProviderError("ACCOUNT_SETTINGS_VALUE_INVALID", 400);
  }
  if (typeof value.licenseMarketplaceOn !== "boolean") throw new ProviderError("ACCOUNT_SETTINGS_VALUE_INVALID", 400);
  return Object.fromEntries(KEYS.map(key => [key, value[key]]));
}
const same = (left, right) => KEYS.every(key => left[key] === right[key]);

/** One typed account command; identity is exclusively the server-held session. */
export function createAccountSettings({ sessions, readWallet, request, enabled = false, auditLog, now = Date.now }) {
  const busy = new Set();
  async function current(session, context) {
    const wallet = await readWallet(session);
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    try { return parseAccountSettings(wallet); }
    catch { throw new ProviderError("ACCOUNT_SETTINGS_UNAVAILABLE", 503); }
  }
  return { async save(context, body) {
    const session = await sessions.requireSession(context);
    if (!enabled || ACCOUNT_SETTINGS_COMMAND.liveAccepted !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
    exact(body, ["expected", "proposed"]);
    const expected = parseAccountSettings(body.expected), proposed = parseAccountSettings(body.proposed);
    const scope = session.walletAddress.toLowerCase();
    if (busy.has(scope)) throw new ProviderError("ACCOUNT_SETTINGS_IN_PROGRESS", 409);
    busy.add(scope);
    try {
      const before = await current(session, context);
      if (!same(before, expected)) throw new ProviderError("ACCOUNT_SETTINGS_CHANGED_SINCE_REVIEW", 409);
      if (same(before, proposed)) return { state: "verified", wallet: before, checkedAt: new Date(now()).toISOString() };
      // Do not retry this mutation. A lost response can still have committed.
      try { await request(ACCOUNT_SETTINGS_COMMAND.path, { method: "POST", accessToken: session.accessToken, body: proposed }); }
      catch { /* The wallet-bound readback below establishes the result. */ }
      let wallet = null;
      try { wallet = await current(session, context); }
      catch (error) { if (error.status === 401) throw error; }
      const verified = wallet !== null && same(wallet, proposed);
      auditLog?.record({ eventType: "account_settings_saved", accountId: session.tenantId, metadata: { state: verified ? "verified" : "unconfirmed" } });
      return verified ? { state: "verified", wallet, checkedAt: new Date(now()).toISOString() } : { state: "unconfirmed" };
    } finally { busy.delete(scope); }
  } };
}
