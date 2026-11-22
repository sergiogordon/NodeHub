/**
 * NodeHub agent configuration. Everything defaults to off: with no variables
 * set there is no agent, every agent route refuses, and no panel is shown.
 */
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,98}$/;
const PROJECT_ID = /^prj_[A-Za-z0-9]{8,64}$/;
const TEAM_ID = /^team_[A-Za-z0-9]{8,64}$/;

/** Models an owner may choose. Each supports tools, vision-free chat and zero data retention on AI Gateway. */
export const AGENT_MODELS = Object.freeze([
  Object.freeze({ id: "anthropic/claude-sonnet-5.5", label: "Sonnet 5.5", note: "Balanced. Recommended." }),
  Object.freeze({ id: "anthropic/claude-haiku-5.5", label: "Haiku 5.5", note: "Fastest and cheapest." }),
  Object.freeze({ id: "anthropic/claude-opus-5.5", label: "Opus 5.5", note: "Deepest analysis. Costs about twice as much." }),
  Object.freeze({ id: "openai/gpt-6.1-sol", label: "GPT-6.1 Sol", note: "OpenAI alternative." }),
]);
export const AGENT_DEFAULT_MODEL = AGENT_MODELS[0].id;
export const AGENT_DAILY_TURNS = 200;
export const AGENT_MONTHLY_USD_DEFAULT = 25;
export const AGENT_MESSAGE_MAX = 4000;
export const AGENT_ACTION_TTL_MS = 15 * 60 * 1000;
/** Demo-only identity. `assertProductionConfig` refuses demo and fixture modes in production. */
export const AGENT_DEMO_PRINCIPAL = Object.freeze({ accountId: `acct_${"demo".repeat(9)}`, subjectId: "fixture-uno-user-1" });

export const isAgentModel = id => AGENT_MODELS.some(model => model.id === id);

/**
 * Builds a part of the agent that NodeHub can run without. Everything here is
 * built at startup, so without this one mistake would take every route down.
 */
export function startOptional(event, build, log = console.error) {
  try { return build(); }
  catch (error) {
    // The code only: a message could carry configuration.
    log(JSON.stringify({ event, code: /^[A-Z0-9_]{1,64}$/.test(error?.code ?? "") ? error.code : error?.name ?? "Error" }));
    return null;
  }
}

function monthlyUsd(value) {
  if (value === undefined || value === "") return AGENT_MONTHLY_USD_DEFAULT;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1000 ? parsed : 0;
}

export function agentConfigFromEnv(env = {}) {
  const tenants = new Set(String(env.NODEHUB_AGENT_TENANT_IDS ?? "").split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value)));
  const team = SLUG.test(env.NODEHUB_AGENT_OIDC_TEAM ?? "") ? env.NODEHUB_AGENT_OIDC_TEAM : null;
  const teamId = TEAM_ID.test(env.NODEHUB_AGENT_OIDC_TEAM_ID ?? "") ? env.NODEHUB_AGENT_OIDC_TEAM_ID : null;
  const projectId = PROJECT_ID.test(env.NODEHUB_AGENT_PROJECT_ID ?? "") ? env.NODEHUB_AGENT_PROJECT_ID : null;
  const project = SLUG.test(env.NODEHUB_AGENT_PROJECT_NAME ?? "") ? env.NODEHUB_AGENT_PROJECT_NAME : null;
  let url = null;
  try {
    const parsed = new URL(env.NODEHUB_AGENT_URL ?? "");
    const loopback = ["127.0.0.1", "localhost"].includes(parsed.hostname);
    if ((parsed.protocol === "https:" || loopback) && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search) url = parsed.origin;
  } catch { /* not configured */ }
  return Object.freeze({
    enabled: env.NODEHUB_AGENT_ENABLED === "1",
    writes: env.NODEHUB_AGENT_WRITES === "1",
    leaseReview: env.NODEHUB_AGENT_LEASE_REVIEW === "1",
    // Ending leases needs its own switch, on top of writes and the deployment's UNETWORK_LIVE_MUTATIONS.
    leaseRevoke: env.NODEHUB_AGENT_LEASE_REVOKE === "1",
    tenants,
    url,
    oidc: team && teamId && projectId && project ? Object.freeze({ team, teamId, projectId, project }) : null,
    monthlyUsd: monthlyUsd(env.NODEHUB_AGENT_OWNER_MONTHLY_USD),
    // Local fixture runs only; ignored outside fixture mode (see service.mjs).
    devToken: typeof env.NODEHUB_AGENT_DEV_TOKEN === "string" && env.NODEHUB_AGENT_DEV_TOKEN.length >= 32 ? env.NODEHUB_AGENT_DEV_TOKEN : null,
  });
}
