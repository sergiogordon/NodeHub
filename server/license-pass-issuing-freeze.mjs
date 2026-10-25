/**
 * When NODEHUB_LICENSE_PASS_WRITES_FROZEN=1, operator configuration (paused pass
 * setup, token binding, pause) stays available while issuance and Unetwork
 * inventory writes remain blocked together with the issuing gates.
 */

export function licensePassIssuingFrozenFromEnv(env = {}) {
  const flag = env.NODEHUB_LICENSE_PASS_WRITES_FROZEN;
  if (flag !== undefined && flag !== "0" && flag !== "1") throw new Error("LICENSE_PASS_FREEZE_CONFIG_INVALID");
  return flag === "1";
}

const ISSUING_OWNER_ACTIONS = new Set(["open", "add-pool", "remove-pool", "refresh-pool", "stock-existing"]);

/**
 * @param {string} action normalized owner action (wallet-create, save, publish, …)
 * @param {{ scalableMode?: boolean }} options pass config when known
 */
export function licensePassOwnerActionBlockedDuringIssuingFreeze(action, { scalableMode = false } = {}) {
  if (!action || typeof action !== "string") return true;
  if (ISSUING_OWNER_ACTIONS.has(action)) return true;
  if (action === "publish" && scalableMode !== true) return true;
  return false;
}

export function licensePassOwnerActivateBlockedDuringIssuingFreeze(env = {}) {
  return licensePassIssuingFrozenFromEnv(env);
}
