import { getLeaseWriteCommand } from "./lease-actions.mjs";
import { issueLeaseCode, walletInventoryLicensePassWriteCommands } from "./license-pass-provider.mjs";
import { licensePassReissueEnabledFromEnv } from "./license-pass-reissue.mjs";
import { licensePassRevokeEnabledFromEnv } from "./license-pass-revoke.mjs";

/** Bind the phase runner to bounded reads and the existing hardened issuer. */
export function bindReissueProvider({ env = {}, tenantId, licenseId, ownerSubjectId, ownerWalletAddress, terms, getSession,
  readLeaseCode, readOwnedLicenses, request, ownsMutationLock, beforeEnd = null, validateTarget = null, now = Date.now } = {}) {
  const end = getLeaseWriteCommand("licenses.end-lease");
  const currentSession = async () => {
    if (typeof getSession !== "function") throw new Error("REISSUE_SESSION_UNAVAILABLE");
    const session = await getSession();
    if (!session || session.tenantId !== tenantId || session.subjectId !== ownerSubjectId || typeof session.walletAddress !== "string"
      || typeof ownerWalletAddress !== "string" || session.walletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()
      || typeof session.accessToken !== "string" || !session.accessToken) throw new Error("REISSUE_OWNER_UNVERIFIED");
    return session;
  };
  const ensureEnabled = () => {
    const commands = walletInventoryLicensePassWriteCommands({ env });
    if (!licensePassReissueEnabledFromEnv(env) || !licensePassRevokeEnabledFromEnv(env)
      || env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== "1" || env.UNETWORK_LIVE_MUTATIONS !== "1"
      || commands.gate.enabled !== true || end?.liveAccepted !== true) throw new Error("REISSUE_DISABLED");
    return commands;
  };
  const readLease = async () => {
    if (typeof readLeaseCode !== "function") throw new Error("REISSUE_READ_UNAVAILABLE");
    return readLeaseCode(await currentSession(), licenseId, { timeoutMs: 2500, requireJsonBody: true, requireLiteralNull: true });
  };
  const readOwnedRow = async () => {
    if (typeof readOwnedLicenses !== "function") throw new Error("REISSUE_READ_UNAVAILABLE");
    const rows = await readOwnedLicenses(await currentSession(), [licenseId], { timeoutMs: 2500, requireRawRevokeFields: true });
    return Array.isArray(rows) ? rows.find(row => row?.id === licenseId) ?? null : null;
  };
  const guardedRequest = async (phase, path, options, onDispatch = null) => {
    let session;
    try {
      ensureEnabled();
      session = await currentSession();
      if (phase === "create_dispatched" && validateTarget && await validateTarget(session) !== true) throw new Error("REISSUE_TARGET_INELIGIBLE");
      if (typeof request !== "function" || typeof ownsMutationLock !== "function" || await ownsMutationLock(phase) !== true) throw new Error("REISSUE_LOCK_UNAVAILABLE");
      ensureEnabled();
    } catch (error) {
      const failure = new Error("REISSUE_WRITE_NOT_DISPATCHED", { cause: error });
      failure.writeNotDispatched = true;
      throw failure;
    }
    onDispatch?.();
    return request(path, { ...options, accessToken: session.accessToken });
  };
  return Object.freeze({
    readLease,
    readOwnedRow,
    endLease: async () => {
      if (beforeEnd) {
        try { if (await beforeEnd() !== true) throw new Error("REISSUE_AUDIT_UNAVAILABLE"); }
        catch (error) { const failure = new Error("REISSUE_WRITE_NOT_DISPATCHED", { cause: error }); failure.writeNotDispatched = true; throw failure; }
      }
      return guardedRequest("end_dispatched", end.path, { method: end.method, timeoutMs: 2500, requireStatus200: true, body: { licenseId } });
    },
    issue: async ({ onCreateFacts }) => {
      let createSent = false;
      try {
        const commands = ensureEnabled();
        const session = await currentSession();
        const row = await readOwnedRow();
        if (row?.flagged !== false || row?.inTransit !== false || row?.isBound !== false || row?.isLeased !== false) throw new Error("REISSUE_TARGET_INELIGIBLE");
        return await issueLeaseCode({ session, ownerWalletAddress, row, selection: { licenseId, ...terms }, enabled: true,
          settingsCommand: commands.settingsCommand, command: commands.command, createHardening: true, propagateCreateClientErrors: true,
          request: (path, options) => guardedRequest("create_dispatched", path, options, path === commands.command.path ? () => { createSent = true; } : null),
          readback: readLease, onCreateFacts, now });
      } catch (error) {
        if (createSent) throw error;
        const failure = new Error("REISSUE_WRITE_NOT_DISPATCHED", { cause: error });
        failure.writeNotDispatched = true; failure.createOutcome = "refused";
        throw failure;
      }
    },
  });
}

/** Join the runner to its owner-bound provider and phase-specific durable fence. */
export async function runBoundReissue({ store, env = {}, tenantId, entryId, reservationId, reissueId, lockOwner, licenseId,
  ownerSubjectId, ownerWalletAddress, reservation, allocation, terms, getSession, readLeaseCode, readOwnedLicenses,
  request, newReservationId, sleep, beforeEnd = null, validateTarget = null, adminTermsChange = false, now = Date.now } = {}) {
  if (!licensePassReissueEnabledFromEnv(env)) return { status: "refused", reasonCode: "REISSUE_DISABLED" };
  if (!licensePassRevokeEnabledFromEnv(env) || env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== "1"
    || env.UNETWORK_LIVE_MUTATIONS !== "1" || walletInventoryLicensePassWriteCommands({ env }).gate.enabled !== true
    || getLeaseWriteCommand("licenses.end-lease")?.liveAccepted !== true) return { status: "refused", reasonCode: "REISSUE_WRITE_DISABLED" };
  const { runReissue } = await import("./license-pass-reissue.mjs");
  const provider = bindReissueProvider({ env, tenantId, licenseId, ownerSubjectId, ownerWalletAddress, terms, getSession, readLeaseCode,
    readOwnedLicenses, request, beforeEnd, validateTarget, now, ownsMutationLock: phase => store.ownsReissueMutationLock({ tenantId, entryId, reservationId, reissueId, lockOwner, phase, nowAt: new Date(now()).toISOString() }) });
  return runReissue({ env, store, tenantId, entryId, reservationId, reissueId, lockOwner, licenseId, ownerWalletAddress,
    reservation, allocation, terms, adminTermsChange, newReservationId, sleep, now, ...provider });
}
