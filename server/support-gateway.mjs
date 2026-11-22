/**
 * Reply drafting through Vercel AI Gateway (docs/drafts-on-gateway.md).
 *
 * Off by default. An account drafts through the gateway only when the flag is
 * on, the account is listed, and this deployment can mint a Vercel OIDC token.
 * Every other account keeps its own OpenAI key path unchanged, and a listed
 * account never falls back to one.
 */
export const GATEWAY_ORIGIN = "https://ai-gateway.vercel.sh";
export const GATEWAY_RESPONSES_URL = `${GATEWAY_ORIGIN}/v1/responses`;

/**
 * Both models cost $0.10 in and $0.50 out per million tokens (gateway list,
 * 2026-11-22). A run is at most two calls of 96,000 request bytes and 2,200
 * output tokens, about two cents, inside the ten cents the ledger reserves.
 * Check that bound before adding a model.
 *
 * `strictSchema`: the provider's decoder accepts `pattern` and array bounds.
 * The server enforces the same limits on every answer either way.
 * `reasoning`: at "low", Haiku spent nearly all 2,200 output tokens thinking and
 * the reply was cut off (live test, 2026-11-22).
 */
export const GATEWAY_DRAFT_MODELS = Object.freeze({
  "anthropic/claude-haiku-5.5": Object.freeze({ strictSchema: false, reasoning: "none" }),
  "openai/gpt-6-luna": Object.freeze({ strictSchema: true, reasoning: "low" }),
});
/** Luna followed the citation rules in live tests; Haiku did not (docs/drafts-on-gateway.md). */
export const GATEWAY_DEFAULT_DRAFT_MODEL = "openai/gpt-6-luna";

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const failure = (code, status) => Object.assign(new Error(code), { code, status });

export function gatewayDraftConfigFromEnv(env = {}) {
  const model = env.NODEHUB_DRAFTS_GATEWAY_MODEL || GATEWAY_DEFAULT_DRAFT_MODEL;
  return Object.freeze({
    // An unknown model turns drafting off; it never selects a different one.
    enabled: env.NODEHUB_DRAFTS_GATEWAY_ENABLED === "1" && Object.hasOwn(GATEWAY_DRAFT_MODELS, model),
    model,
    tenants: new Set(String(env.NODEHUB_DRAFTS_GATEWAY_TENANT_IDS ?? "").split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value))),
  });
}

/** A draft is bound to the model that wrote it: changing the model retires it. */
export function gatewayDraftRevision(model) {
  return `gateway-v1:${model}`;
}

/**
 * Settings seen by drafting and delivery. For a listed account they are the
 * gateway's; for anyone else they are the account's own Luna settings.
 */
export function createDraftSettings({ config, token = null, lunaSettings, assertOwner }) {
  if (!config || !lunaSettings || typeof assertOwner !== "function") throw new Error("DRAFT_SETTINGS_INVALID");
  const usesGateway = session => config.enabled && typeof token === "function" && config.tenants.has(session?.tenantId);

  async function runtime(session, expectedRevision = null) {
    if (!usesGateway(session)) return lunaSettings.runtime(session, expectedRevision);
    assertOwner(session);
    const revision = gatewayDraftRevision(config.model);
    if (expectedRevision && expectedRevision !== revision) throw failure("LUNA_SETTINGS_CHANGED", 409);
    return Object.freeze({ revision, apiKey: null, gateway: Object.freeze({ model: config.model, token }) });
  }

  async function enabled(session) {
    if (!usesGateway(session)) return lunaSettings.enabled(session);
    try { assertOwner(session); return true; } catch (error) {
      if (error?.code === "LUNA_OWNER_REQUIRED") return false;
      throw error;
    }
  }

  return Object.freeze({ runtime, enabled, usesGateway });
}
