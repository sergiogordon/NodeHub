import { strictRevokeListProof } from "./license-pass-revoke.mjs";

/** Reissue is available only after the deployment explicitly enables it. */
export function licensePassReissueEnabledFromEnv(env = {}) {
  return env?.NODEHUB_LICENSE_PASS_REISSUE_ENABLED === "1";
}

/**
 * Confirm an already-dispatched end using the same evidence as safe revoke.
 * The caller provides bounded provider reads and a fresh session. This function
 * does not end a lease, change storage, or infer confirmation from a timeout.
 */
export async function confirmReissueEndReadback({ licenseId, ownerWalletAddress, readLease, readOwnedRow, sleep, now = Date.now, delayMs = 30000 } = {}) {
  if (typeof licenseId !== "string" || !licenseId || typeof ownerWalletAddress !== "string" || !ownerWalletAddress
    || typeof readLease !== "function" || typeof readOwnedRow !== "function" || typeof sleep !== "function"
    || typeof now !== "function" || !Number.isFinite(delayMs) || delayMs < 30000 || delayMs > 35000) return false;
  try {
    if (await readLease() !== null) return false;
    const row = await readOwnedRow();
    if (row?.id !== licenseId || typeof row.ownerWalletAddress !== "string"
      || row.ownerWalletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()) return false;
    if (!strictRevokeListProof(row)) return false;
    const firstAt = now();
    if (!Number.isFinite(firstAt)) return false;
    await sleep(delayMs);
    const secondAt = now();
    if (!Number.isFinite(secondAt) || secondAt - firstAt < delayMs) return false;
    return await readLease() === null;
  } catch { return false; }
}
