import { randomBytes } from "node:crypto";
import { licensePassAdminToolsEnabledFromEnv, previewPassTerms } from "./license-pass-admin-tools.mjs";

// Storage binds the preview ID to the owner, target and exact terms. Its
// reissue ID must remain stable across retries, including a lost response.
export function createAdminTermsCommands({ env = {}, sessions, assertOwner, readTarget, previews, reissue, now = Date.now } = {}) {
  const refused = reasonCode => ({ status: "refused", reasonCode });
  async function owner(context) {
    const session = await sessions.requireSession(context);
    await assertOwner(session);
    return session;
  }
  async function currentTarget(context, session, reservationId, allowRecovery = false) {
    const target = await readTarget(session, reservationId, { allowRecovery });
    if (!target || target.reservationId !== reservationId || target.tenantId !== session.tenantId) return null;
    if (await sessions.requireSession(context) !== session) return null;
    await assertOwner(session);
    return target;
  }
  return Object.freeze({
    async preview(context, { reservationId, terms } = {}) {
      if (!licensePassAdminToolsEnabledFromEnv(env)) return refused("ADMIN_TOOLS_DISABLED");
      if (typeof reservationId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(reservationId)) return refused("TERMS_TARGET_INVALID");
      const session = await owner(context);
      const target = await currentTarget(context, session, reservationId);
      if (!target) return refused("TERMS_TARGET_UNAVAILABLE");
      return previewPassTerms({ env, terms, savePreview: async validated => {
        const id = randomBytes(32).toString("hex");
        const saved = await previews.create({ id, tenantId: session.tenantId, subjectId: session.subjectId,
          walletAddress: session.walletAddress.toLowerCase(), reservationId, terms: validated, expiresAt: now() + 120000 });
        return saved === true ? id : null;
      } });
    },
    async confirm(context, { previewId, confirm } = {}) {
      if (!licensePassAdminToolsEnabledFromEnv(env)) return refused("ADMIN_TOOLS_DISABLED");
      if (confirm !== true) return refused("TERMS_CONFIRM_REQUIRED");
      if (typeof previewId !== "string" || !/^[0-9a-f]{64}$/.test(previewId)) return refused("TERMS_PREVIEW_REQUIRED");
      const session = await owner(context);
      const preview = await previews.read({ id: previewId, tenantId: session.tenantId, subjectId: session.subjectId, walletAddress: session.walletAddress.toLowerCase() });
      if (!preview || (!preview.started && preview.expiresAt <= now())) return refused("TERMS_PREVIEW_REQUIRED");
      const target = await currentTarget(context, session, preview.reservationId, true);
      if (!target) return refused("TERMS_TARGET_UNAVAILABLE");
      const claimed = await previews.claim({ id: previewId, tenantId: session.tenantId, subjectId: session.subjectId, walletAddress: session.walletAddress.toLowerCase(), now: now() });
      if (!claimed || claimed.reservationId !== preview.reservationId) return refused("TERMS_PREVIEW_REQUIRED");
      return reissue({ session, target, terms: claimed.terms, reissueId: previewId });
    },
  });
}
