import { randomUUID } from "node:crypto";
import { SUPPORT_PILOT, supportPilotForTenant } from "./support-pilot-budget.mjs";

export const LUNA_SETTINGS_ROUTE = "/api/settings/luna";
export const LUNA_TERMS = Object.freeze({
  version: "luna-self-service-2026-10-02-v1", provider: "OpenAI", model: "gpt-6-luna",
  pricingVerifiedAt: "2026-10-02T00:00:00.000Z", pricingValidUntil: "2026-11-01T00:00:00.000Z",
  pricingUrl: "https://developers.openai.com/api/docs/models/gpt-6-luna",
  standardInputUsdPerMillion: 0.10, cachedInputUsdPerMillion: 0.01, cacheWriteUsdPerMillion: 0.125, outputUsdPerMillion: 0.50,
  maxRuns: SUPPORT_PILOT.maxRuns, reservedUsdPerRun: 0.10, totalReservationUsd: 1,
  maxInputTokensPerCall: SUPPORT_PILOT.maxInputTokensPerCall, maxOutputTokensPerCall: SUPPORT_PILOT.maxOutputTokensPerCall,
  maxGenerationCallsPerRun: 2, maxTokenCountCallsPerRun: 2,
});
export function lunaRatesCurrent(now = Date.now) {
  const checkedAt = now();
  return checkedAt >= Date.parse(LUNA_TERMS.pricingVerifiedAt) && checkedAt < Date.parse(LUNA_TERMS.pricingValidUntil);
}
export function platformSupportFundingAvailable({ consent = false, budgetApproved = false, apiKey = null, now = Date.now } = {}) {
  return consent === true && budgetApproved === true && typeof apiKey === "string" && apiKey.length > 0 && lunaRatesCurrent(now);
}
const failure = (code, status = 400) => Object.assign(new Error(code), { code, status });
const revisionValid = value => value === null || typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
const keyValid = value => typeof value === "string" && /^sk-[A-Za-z0-9_-]{16,500}$/.test(value);

export function parseLunaSettingsCommand(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !["save_key", "enable", "disable", "delete_key"].includes(body.action)
    || !revisionValid(body.revision) || Object.keys(body).some(key => !["action", "revision", "apiKey", "termsVersion", "dataConsent", "budgetConsent"].includes(key))) throw failure("LUNA_SETTINGS_INVALID");
  if (body.action === "save_key" ? !keyValid(body.apiKey) : body.apiKey !== undefined) throw failure("LUNA_KEY_INVALID");
  if (body.action === "enable" && (body.termsVersion !== LUNA_TERMS.version || body.dataConsent !== true || body.budgetConsent !== true)) throw failure("LUNA_CONSENT_REQUIRED", 403);
  if (body.action !== "enable" && ["termsVersion", "dataConsent", "budgetConsent"].some(key => body[key] !== undefined)) throw failure("LUNA_SETTINGS_INVALID");
  return body;
}

/** Read-only model access check. No customer data, generation or error echo. */
export async function verifyLunaModelAccess(apiKey, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    // workerd rejects redirect:"error" before issuing any request. Manual
    // returns redirects to the !ok gate below without forwarding credentials.
    const response = await fetchImpl("https://api.openai.com/v1/models/gpt-6-luna", { method: "GET", redirect: "manual", signal: controller.signal, headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" } });
    if (!response.ok) {
      await response.body?.cancel();
      throw failure(response.status === 401 || response.status === 403 ? "LUNA_KEY_ACCESS_DENIED" : response.status === 404 ? "LUNA_MODEL_UNAVAILABLE" : "LUNA_ACCESS_CHECK_FAILED", 422);
    }
    const reader = response.body?.getReader();
    if (!reader) throw failure("LUNA_ACCESS_CHECK_FAILED", 502);
    let bytes = 0, text = "";
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 16_384) throw failure("LUNA_ACCESS_CHECK_FAILED", 502);
        text += decoder.decode(value, { stream: true });
      }
    } finally { await reader.cancel(); }
    let model;
    try { model = JSON.parse(text + decoder.decode()); } catch { throw failure("LUNA_ACCESS_CHECK_FAILED", 502); }
    if (model?.id !== LUNA_TERMS.model || model?.object !== "model") throw failure("LUNA_MODEL_UNAVAILABLE", 422);
  } catch (error) {
    if (["LUNA_KEY_ACCESS_DENIED", "LUNA_MODEL_UNAVAILABLE", "LUNA_ACCESS_CHECK_FAILED"].includes(error?.code)) throw error;
    throw failure("LUNA_ACCESS_CHECK_FAILED", 502);
  } finally { clearTimeout(timer); }
}

export function createLunaSettings({ store, fetchImpl = fetch, now = Date.now, assertOwner = () => {} } = {}) {
  const stamp = () => new Date(now()).toISOString();
  function owner(session) {
    assertOwner(session);
    if (!session?.tenantId || !session?.subjectId) throw failure("LUNA_OWNER_REQUIRED", 403);
    if (!store) throw failure("LUNA_STORAGE_UNAVAILABLE", 503);
    return [session.tenantId, session.subjectId];
  }
  const ratesCurrent = () => lunaRatesCurrent(now);
  async function status(session) {
    const ids = owner(session);
    const policy = supportPilotForTenant(ids[0]);
    const [record, used] = await Promise.all([store.load(...ids), store.reservedRuns(ids[0])]);
    return { revision: record?.revision ?? null, keyConfigured: Boolean(record?.apiKey), enabled: record?.enabled === true && record?.termsVersion === LUNA_TERMS.version && ratesCurrent(),
      accessVerifiedAt: record?.accessVerifiedAt ?? null, consentAcceptedAt: record?.consentAcceptedAt ?? null,
      pricingCurrent: ratesCurrent(), usedRuns: used, remainingRuns: Math.max(0, policy.maxRuns - used), terms: { ...LUNA_TERMS, maxRuns: policy.maxRuns, totalReservationUsd: policy.maxRuns * policy.reservedMicroUsdPerRun / 1_000_000 } };
  }
  async function command(session, raw, { assertSession = () => {} } = {}) {
    const ids = owner(session), body = parseLunaSettingsCommand(raw);
    const previous = await store.load(...ids);
    if ((previous?.revision ?? null) !== body.revision) throw failure("LUNA_SETTINGS_CHANGED", 409);
    let next = { apiKey: null, enabled: false, accessVerifiedAt: null, consentAcceptedAt: null, termsVersion: null, ...previous };
    if (body.action === "save_key") {
      await verifyLunaModelAccess(body.apiKey, fetchImpl);
      next = { ...next, apiKey: body.apiKey, enabled: false, accessVerifiedAt: stamp(), consentAcceptedAt: null, termsVersion: null };
    } else if (body.action === "enable") {
      if (!next.apiKey) throw failure("LUNA_KEY_REQUIRED", 409);
      if (!ratesCurrent()) throw failure("LUNA_PRICING_REVIEW_REQUIRED", 503);
      if (await store.reservedRuns(ids[0]) >= supportPilotForTenant(ids[0]).maxRuns) throw failure("SUPPORT_PILOT_LIMIT_REACHED", 429);
      await verifyLunaModelAccess(next.apiKey, fetchImpl);
      next = { ...next, enabled: true, accessVerifiedAt: stamp(), consentAcceptedAt: stamp(), termsVersion: LUNA_TERMS.version };
    } else if (body.action === "disable") next.enabled = false;
    else next = { ...next, apiKey: null, enabled: false, accessVerifiedAt: null, consentAcceptedAt: null, termsVersion: null };
    await assertSession();
    owner(session);
    await store.save(...ids, body.revision, { ...next, revision: randomUUID(), updatedAt: stamp() });
    await assertSession();
    return status(session);
  }
  async function runtime(session, expectedRevision = null) {
    const ids = owner(session), record = await store.load(...ids);
    if (!record?.enabled || !record.apiKey || record.termsVersion !== LUNA_TERMS.version) throw failure("SUPPORT_ASSIST_DISABLED", 503);
    if (!ratesCurrent()) throw failure("LUNA_PRICING_REVIEW_REQUIRED", 503);
    if (expectedRevision && record.revision !== expectedRevision) throw failure("LUNA_SETTINGS_CHANGED", 409);
    return record;
  }
  async function enabled(session) {
    try { await runtime(session); return true; } catch (error) {
      if (["SUPPORT_ASSIST_DISABLED", "LUNA_OWNER_REQUIRED", "LUNA_PRICING_REVIEW_REQUIRED"].includes(error?.code)) return false;
      throw error;
    }
  }
  return Object.freeze({ status, command, runtime, enabled });
}

export const isGatewayRevision = value => typeof value === "string" && /^gateway-v1:[a-z0-9./-]{1,80}$/.test(value);

/** Shared preview/confirmation gate; a reviewed draft is not enduring consent. */
export async function authorizeLunaDelivery(input, { runs, settings, enabled, selfService } = {}) {
  if (!await enabled(input.session)) throw failure("SUPPORT_ASSIST_DISABLED", 503);
  const run = await runs.authorizeDelivery(input);
  // A gateway draft is checked however the account is routed now, so turning
  // the gateway off cannot leave it deliverable under another funding path.
  if (selfService || isGatewayRevision(run.settingsRevision)) {
    // A UUID is a saved Luna settings revision; the other form is a gateway
    // draft (support-gateway.mjs). settings.runtime refuses any mismatch.
    if (!run.settingsRevision || !revisionValid(run.settingsRevision) && !isGatewayRevision(run.settingsRevision)) throw failure("LUNA_SETTINGS_CHANGED", 409);
    await settings.runtime(input.session, run.settingsRevision);
  }
  return run;
}
