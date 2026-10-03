import { parseAccountSettings } from "../server/account-settings.mjs";
import { healthyAccountRead } from "./cloudflare-acceptance-contracts.mjs";

const STAGING = "https://staging.unetworknodes.io";
const KEYS = ["licenseLeaseDefaultSharePercentage", "licenseLeaseDefaultDurationMonths", "licenseLeaseDefaultMinUptimePercentage", "licenseMarketplaceOn"];
const same = (left, right) => left && right && KEYS.every(key => left[key] === right[key]);

export function validSignInCookies(cookies, secure) {
  const prefix = secure ? "__Host-nodehub_" : "nodehub_";
  const names = cookies.map(value => value.split("=", 1)[0].trim());
  if (cookies.length !== 3 || new Set(names).size !== 3 || !["session", "challenge", "demo"].every(name => names.includes(prefix + name))) return false;
  return cookies.every((value, index) => !value.includes(",") && /;\s*HttpOnly(?:;|$)/i.test(value)
    && (names[index] === `${prefix}demo` ? /;\s*SameSite=Lax(?:;|$)/i.test(value) : /;\s*SameSite=Strict(?:;|$)/i.test(value)) && /;\s*Path=\/(?:;|$)/i.test(value)
    && (!secure || /;\s*Secure(?:;|$)/i.test(value)) && !/;\s*Domain=/i.test(value)
    && (value.startsWith(`${prefix}session=`)
      ? value.split(";", 1)[0] !== `${prefix}session=`
      : value.startsWith(`${names[index]}=;`) && /;\s*Max-Age=0(?:;|$)/i.test(value)));
}

export const eligibleLeaseAcceptanceTarget = (baseUrl, freshWallet) => baseUrl === STAGING && freshWallet === true;

/** Explicit staging-only provider write, followed by verified restoration. */
export async function runLeaseDefaultsAcceptance({ baseUrl, freshWallet, walletAddress, call, record }) {
  if (!eligibleLeaseAcceptanceTarget(baseUrl, freshWallet)) {
    record("lease-default acceptance requires a freshly generated staging wallet", false);
    return false;
  }
  let original, proposed, attempted = false, passed = false, restored = false;
  const require = (condition, code) => { if (!condition) throw new Error(code); };
  async function current() {
    const read = await call("/api/account/status");
    require(healthyAccountRead("/api/account/status", read) && read.json.data.source === "upstream" && read.json.data.leasePreferencesWritable === true, "LEASE_PREFERENCES_UNAVAILABLE");
    // A fresh provider wallet can have no initialized preferences. This is a
    // missing prerequisite for this acceptance run, not an invalid save body.
    // Never invent defaults: all original values must be known before writing.
    try { return parseAccountSettings(read.json.data.wallet); }
    catch { throw new Error("LEASE_PREFERENCES_UNAVAILABLE"); }
  }
  function verified(read, expected) {
    return read.status === 200 && read.json?.data?.state === "verified" && same(read.json.data.wallet, expected)
      && typeof read.json.data.checkedAt === "string" && Number.isFinite(Date.parse(read.json.data.checkedAt));
  }
  try {
    const session = await call("/api/session");
    require(session.status === 200 && session.json?.data?.authenticated === true && session.json.data.source === "unetwork"
      && typeof walletAddress === "string" && session.json.data.walletAddress?.toLowerCase() === walletAddress.toLowerCase(), "ACCEPTANCE_WALLET_MISMATCH");
    const inventory = await call("/api/licenses/inventory");
    require(healthyAccountRead("/api/licenses/inventory", inventory) && inventory.json.data.source === "upstream"
      && inventory.json.data.providerTotal === 0 && inventory.json.data.licenses.length === 0, "ACCEPTANCE_EMPTY_INVENTORY_UNPROVEN");
    original = await current();
    record("lease-default acceptance has an authenticated empty staging wallet and real preferences", true);
    proposed = { ...original, licenseLeaseDefaultMinUptimePercentage: original.licenseLeaseDefaultMinUptimePercentage === 100 ? 99 : original.licenseLeaseDefaultMinUptimePercentage + 1 };
    attempted = true;
    const save = await call("/api/account/settings", { method: "POST", body: { expected: original, proposed } });
    require(verified(save, proposed), "ACCEPTANCE_SAVE_UNCONFIRMED");
    require(same(await current(), proposed), "ACCEPTANCE_SAVE_NOT_PERSISTED");
    record("lease defaults persist through a fresh provider-bound read", true);
    const stale = await call("/api/account/settings", { method: "POST", body: { expected: original, proposed } });
    require(stale.status === 409 && stale.json?.error?.code === "ACCOUNT_SETTINGS_CHANGED_SINCE_REVIEW", "ACCEPTANCE_STALE_REVIEW_NOT_REFUSED");
    record("a stale lease review is refused", true);
    passed = true;
  } catch (error) {
    record("live lease-default acceptance", false, error.message);
  } finally {
    if (attempted) {
      try {
        const observed = await current();
        if (same(observed, original)) {
          restored = true;
        } else {
          require(same(observed, proposed), "ACCEPTANCE_RESTORATION_CONFLICT_REQUIRES_OPERATOR");
          const restore = await call("/api/account/settings", { method: "POST", body: { expected: observed, proposed: original } });
          require(verified(restore, original) && same(await current(), original), "ACCEPTANCE_RESTORATION_UNCONFIRMED_REQUIRES_OPERATOR");
          restored = true;
        }
        record("lease-default restoration verified", true);
      } catch (error) {
        record("lease-default restoration requires operator attention", false, error.message);
      }
    }
  }
  return passed && restored;
}
