import { validatedPassTerms } from "./license-pass-policy.mjs";

// License Pass admin tools are unavailable unless explicitly enabled.
// Routes using this flag must also require the existing owner session and
// verify ownership of the selected license; the flag is not authorization.
export function licensePassAdminToolsEnabledFromEnv(env = {}) {
  return env?.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED === "1";
}

// The caller binds these callbacks to an authenticated owner, fresh owned-list
// reads and the deployment's provider-write pacing. No write is retried.
export async function updatePassAlias({ env = {}, licenseId, alias, readOwnedRow, writeAlias, reserveWrite, deferWrites, pacedWrite } = {}) {
  if (!licensePassAdminToolsEnabledFromEnv(env)) return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
  if (typeof licenseId !== "string" || !licenseId || typeof alias !== "string") return { status: "refused", reasonCode: "ALIAS_INVALID" };
  const normalized = alias.trim();
  if (normalized.length > 24) return { status: "refused", reasonCode: "ALIAS_INVALID" };
  if (typeof readOwnedRow !== "function" || typeof writeAlias !== "function" || (typeof reserveWrite !== "function" && typeof pacedWrite !== "function")) return { status: "refused", reasonCode: "ALIAS_UNAVAILABLE" };
  let row;
  try { row = await readOwnedRow(licenseId); } catch { return { status: "refused", reasonCode: "ALIAS_OWNER_UNVERIFIED" }; }
  if (row?.id !== licenseId) return { status: "refused", reasonCode: "ALIAS_OWNER_UNVERIFIED" };
  if (row.alias === normalized || (row.alias === null && normalized === "")) return { status: "unchanged", alias: normalized };
  if (typeof pacedWrite !== "function") {
    try { if (await reserveWrite() !== true) return { status: "refused", reasonCode: "ALIAS_RATE_LIMITED" }; }
    catch { return { status: "refused", reasonCode: "ALIAS_RATE_LIMITED" }; }
  }
  try {
    const write = () => writeAlias({ alias: normalized, licenseId });
    if (typeof pacedWrite === "function") await pacedWrite(write); else await write();
  }
  catch (error) {
    // Provider HTTP errors carry a safe, synthesized status code, not a raw
    // provider body. A 429 remains uncertain, as required for writes.
    const code = typeof error?.code === "string" ? error.code : "";
    if (error?.message === "BULK_PACER_BUSY") return { status: "refused", reasonCode: "ALIAS_RATE_LIMITED" };
    if (typeof pacedWrite !== "function" && code === "PROVIDER_HTTP_429" && error.retryAfterMs > 0 && typeof deferWrites === "function") {
      try { await deferWrites(error.retryAfterMs); } catch { return { status: "unconfirmed" }; }
    }
    if (/^PROVIDER_HTTP_4\d\d$/.test(code) && code !== "PROVIDER_HTTP_429") return { status: "refused", reasonCode: code };
    if (["UNETWORK_ORIGIN_NOT_ALLOWED", "UNETWORK_CAPTCHA_REQUIRED"].includes(code) && error?.status === 403) return { status: "refused", reasonCode: code };
  }
  try {
    const after = await readOwnedRow(licenseId);
    if (after?.id === licenseId && typeof after.alias === "string" && after.alias === normalized) return { status: "confirmed", alias: normalized };
    if (after?.id === licenseId && after.alias === null && normalized === "") return { status: "confirmed", alias: normalized };
  } catch { /* A failed read cannot confirm the write. */ }
  return { status: "unconfirmed" };
}

export const TERMS_CHANGE_WARNING = "A new code will be created with a new window of at most 12 months from now. The device will be unbound and must re-claim.";

export async function previewPassTerms({ env = {}, terms, savePreview } = {}) {
  if (!licensePassAdminToolsEnabledFromEnv(env)) return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
  if (!terms || typeof terms !== "object" || Array.isArray(terms)
    || !["sharePercentage", "durationMonths", "minUptimePercentage", "marketplaceOn"].every(key => Object.hasOwn(terms, key))
    || Object.keys(terms).some(key => !["sharePercentage", "durationMonths", "minUptimePercentage", "marketplaceOn"].includes(key))) return { status: "refused", reasonCode: "TERMS_INVALID" };
  let validated;
  try { validated = validatedPassTerms(terms); } catch { return { status: "refused", reasonCode: "TERMS_INVALID" }; }
  if (typeof savePreview !== "function") return { status: "refused", reasonCode: "TERMS_PREVIEW_UNAVAILABLE" };
  let previewId;
  try { previewId = await savePreview(validated); } catch { return { status: "refused", reasonCode: "TERMS_PREVIEW_UNAVAILABLE" }; }
  if (typeof previewId !== "string" || !previewId) return { status: "refused", reasonCode: "TERMS_PREVIEW_UNAVAILABLE" };
  return { status: "preview", previewId, terms: validated, warning: TERMS_CHANGE_WARNING };
}

// The route must bind and consume its preview to the owner and exact target.
// The reissue callback must be the existing durable, owner-bound reissue path.
export async function changePassTerms({ env = {}, confirm, previewId, consumePreview, reissue } = {}) {
  if (!licensePassAdminToolsEnabledFromEnv(env)) return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
  if (confirm !== true) return { status: "refused", reasonCode: "TERMS_CONFIRM_REQUIRED" };
  if (typeof previewId !== "string" || !previewId || typeof consumePreview !== "function" || typeof reissue !== "function") return { status: "refused", reasonCode: "TERMS_PREVIEW_REQUIRED" };
  let preview;
  try { preview = await consumePreview(previewId); } catch { return { status: "refused", reasonCode: "TERMS_PREVIEW_REQUIRED" }; }
  if (!preview) return { status: "refused", reasonCode: "TERMS_PREVIEW_REQUIRED" };
  return reissue(preview);
}

export function settingsDefaultsOnlyResult(result) {
  return { ...result, scope: "future defaults only" };
}

export function refusePassExtension(env = {}) {
  if (!licensePassAdminToolsEnabledFromEnv(env)) return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
  return { status: "refused", reasonCode: "EXTEND_REVIEW_ONLY" };
}
