import { strictRevokeAttribution, strictRevokeListProof } from "./license-pass-revoke.mjs";
import { attributeIssuedLeaseReadback } from "./license-pass-provider.mjs";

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

/**
 * Execute one operator-locked reissue. The caller supplies provider operations
 * bound to the verified owner and the durable operator key lock. The response
 * deliberately contains no provider credential or visitor data.
 */
export async function runReissue({ env = {}, store, tenantId, entryId, reservationId, reissueId, lockOwner, licenseId,
  ownerWalletAddress, reservation, allocation, terms, readLease, readOwnedRow, endLease, issue, newReservationId,
  adminTermsChange = false, sleep, now = Date.now } = {}) {
  if (!licensePassReissueEnabledFromEnv(env)) return { status: "refused", reasonCode: "REISSUE_DISABLED" };
  if (adminTermsChange && env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED !== "1") return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
  const unknown = { status: "unknown_retry" };
  const at = () => new Date(now()).toISOString();
  const scope = { tenantId, entryId, reservationId, reissueId, lockOwner };
  const held = () => store.readReissueHold(scope);
  const quarantineEnd = async (notDispatched = false) => { try { await store.quarantineReissueEnd({ ...scope, updatedAt: at(), notDispatched }); } catch { /* hold remains unavailable */ } };
  const quarantineCreate = async (outcome, facts = {}) => { try { await store.quarantineReissueCreate({ ...scope, updatedAt: at(), outcome, ...facts }); } catch { /* hold remains unavailable */ } };
  try {
    if (adminTermsChange && (typeof store.bindAdminReissueTerms !== "function"
      || await store.bindAdminReissueTerms({ ...scope, terms, nowAt: at() }) !== true)) return { status: "refused", reasonCode: "REISSUE_TERMS_UNVERIFIED" };
    let hold = await held();
    if (!hold) {
      const result = await store.acquireReissueHold({ ...scope, nowAt: at(), lockUntil: new Date(now() + 120000).toISOString() });
      if (!result?.acquired) return { status: "refused", reasonCode: "REISSUE_BUSY" };
      hold = await held();
    }
    if (hold?.state === "assigned" && hold.oldAllocationId === reservationId && typeof store.readCompletedReissue === "function") {
      const term = await store.readCompletedReissue(scope);
      if (!term) return unknown;
      return { status: "reissued", delivery: "pending_owner_approval", newTerm: term, deviceMustReclaim: true, old_code_rejection: "unverified" };
    }
    if (hold?.state === "quarantined_uncertain_create") {
      const resume = hold.phase === "end_dispatched" ? store.resumeUncertainReissueEnd : hold.phase === "create_dispatched" ? store.resumeUncertainReissueCreate : null;
      if (typeof resume !== "function" || await resume({ ...scope, updatedAt: at() }) !== true) return unknown;
      hold = await held();
    }
    if (hold?.state !== "reissuing" || hold.oldAllocationId !== reservationId) return unknown;
    if (hold.phase === "acquired") {
      const live = await readLease();
      if (!await strictRevokeAttribution(live, reservation, allocation)) return { status: "refused", reasonCode: "LEASE_NOT_ATTRIBUTABLE" };
      if (await store.dispatchReissueEnd({ ...scope, updatedAt: at() }) !== true) return unknown;
      try { await endLease(); }
      catch (error) {
        if (error?.writeNotDispatched === true) { await quarantineEnd(true); return unknown; }
        // A lost response requires readback, never a second end.
      }
      hold = await held();
    }
    if (hold?.phase === "end_dispatched") {
      if (!await confirmReissueEndReadback({ licenseId, ownerWalletAddress, readLease, readOwnedRow, sleep, now })) { await quarantineEnd(); return unknown; }
      if (await store.confirmReissueEnd({ ...scope, updatedAt: at() }) !== true) { await quarantineEnd(); return unknown; }
      hold = await held();
    }
    let lease;
    if (hold?.phase === "end_confirmed") {
      if (await store.dispatchReissueCreate({ ...scope, updatedAt: at() }) !== true) return unknown;
      try {
        lease = await issue({ onCreateFacts: async facts => {
          if (!facts.createOutcome) return;
          if (await store.recordReissueCreateFacts({ ...scope, updatedAt: at(), ...facts }) !== true) throw new Error("REISSUE_FACTS_UNCONFIRMED");
        } });
      } catch (error) {
        const definitelyNotCreated = ["LICENSE_PASS_PRECREATE_GUARD_FAILED", "LEASE_CODE_SETTINGS_WRITE_FAILED", "LICENSE_PASS_TARGET_NOT_ELIGIBLE", "LICENSE_PASS_OWNER_UNVERIFIED"].includes(error?.code) || error?.writeNotDispatched === true;
        const outcome = error?.createOutcome === "refused" || definitelyNotCreated ? "refused" : "unknown";
        await quarantineCreate(outcome);
        return unknown;
      }
      if (lease?.createOutcome !== "ok") { await quarantineCreate("unknown"); return unknown; }
      hold = await held();
    } else if (hold?.phase === "create_dispatched") {
      if (hold.createOutcome === "refused") { await quarantineCreate("refused"); return unknown; }
      try {
        lease = attributeIssuedLeaseReadback({ value: await readLease(), licenseId, terms, createDispatchedAt: hold.createDispatchedAt });
      } catch { await quarantineCreate("unknown"); return unknown; }
    }
    if (!lease || hold?.phase !== "create_dispatched") return unknown;
    const settled = await store.settleReissueCreate({ ...scope, newReservationId: newReservationId(), updatedAt: at(), leaseCode: lease.code,
      leaseStartAt: lease.startAt, leaseEndAt: lease.endAt, sharePercentage: lease.sharePercentage,
      minUptimePercentage: lease.minUptimePercentage, attributionConfirmed: true,
      ...(adminTermsChange ? { termsSnapshot: terms } : {}) });
    if (!settled) { await quarantineCreate("unknown"); return unknown; }
    return { status: "reissued", delivery: "pending_owner_approval", newTerm: { startAt: lease.startAt, endAt: lease.endAt }, deviceMustReclaim: true, old_code_rejection: "unverified" };
  } catch { return unknown; }
}
