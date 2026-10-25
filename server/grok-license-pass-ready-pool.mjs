import { ProviderError } from "./provider-http.mjs";
import { parseGrokBotSecret } from "./ulo-reply-hmac.mjs";
import {
  LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX,
  LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE,
} from "./license-pass.mjs";

export const GROK_LICENSE_PASS_READY_LIMIT_ROUTE = "/api/automation/license-pass/ready-limit";
export const GROK_LICENSE_PASS_REPLENISH_ROUTE = "/api/automation/license-pass/replenish";
export const GROK_LICENSE_PASS_READY_POOL_ACTOR = "grok-bot";

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const WIDGET_NAME = /^[^\u0000-\u001F\u007F]{1,80}$/;

export function grokLicensePassReadyPoolConfig(env = {}) {
  const allowedHmacTenantIds = typeof env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS === "string"
    ? [...new Set(env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS.split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value)))].slice(0, 32)
    : [];
  return Object.freeze({
    grokSecret: parseGrokBotSecret(env.NODEHUB_GROK_BOT_HMAC_SECRET),
    allowedHmacTenantIds: Object.freeze(allowedHmacTenantIds),
    enabled: env.NODEHUB_GROK_LICENSE_PASS_READY_POOL === "1",
  });
}

function exactKeys(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_BODY_INVALID", 400);
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some(key => !allowed.has(key))) throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_BODY_INVALID", 400);
}

function assertEnabled(config) {
  if (!config?.enabled) throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_DISABLED", 503);
  if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
}

function assertTenant(config, tenantId) {
  if (!config.allowedHmacTenantIds?.includes(tenantId)) throw new ProviderError("ULO_REPLY_TENANT_FORBIDDEN", 403);
}

export function parseGrokLicensePassReadyLimitBody(body) {
  exactKeys(body, new Set(["tenantId", "widgetName", "readyLeaseLimit", "expectedRevision"]));
  if (typeof body.tenantId !== "string" || !ACCOUNT_ID.test(body.tenantId)) throw new ProviderError("ULO_REPLY_TENANT_INVALID", 400);
  if (typeof body.widgetName !== "string" || !WIDGET_NAME.test(body.widgetName)) throw new ProviderError("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
  if (!Number.isInteger(body.readyLeaseLimit) || body.readyLeaseLimit < 0 || body.readyLeaseLimit > LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX) {
    throw new ProviderError("LICENSE_PASS_READY_LEASE_LIMIT_INVALID", 400);
  }
  if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) throw new ProviderError("LICENSE_PASS_EDIT_CONFLICT", 409);
  return Object.freeze({
    tenantId: body.tenantId,
    widgetName: body.widgetName,
    readyLeaseLimit: body.readyLeaseLimit,
    expectedRevision: body.expectedRevision,
  });
}

export function parseGrokLicensePassReplenishBody(body) {
  exactKeys(body, new Set(["tenantId", "widgetName", "maxRounds"]));
  if (typeof body.tenantId !== "string" || !ACCOUNT_ID.test(body.tenantId)) throw new ProviderError("ULO_REPLY_TENANT_INVALID", 400);
  if (typeof body.widgetName !== "string" || !WIDGET_NAME.test(body.widgetName)) throw new ProviderError("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
  const maxRounds = body.maxRounds === undefined ? 16 : body.maxRounds;
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 32) throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_BODY_INVALID", 400);
  return Object.freeze({
    tenantId: body.tenantId,
    widgetName: body.widgetName,
    maxRounds,
  });
}

export function createGrokLicensePassReadyPool({
  licensePass,
  config = grokLicensePassReadyPoolConfig({}),
  auditLog = null,
} = {}) {
  if (!licensePass || typeof licensePass.setReadyLeaseLimitAutomation !== "function" || typeof licensePass.replenishReadyLeasePoolAutomation !== "function") {
    throw new Error("LICENSE_PASS_READY_AUTOMATION_DEPENDENCY_INVALID");
  }

  function auditLimit(tenantId, readyLeaseLimit) {
    auditLog?.record?.({
      eventType: "license_pass_ready_limit_updated",
      accountId: tenantId,
      metadata: { route: "automation-ready-limit", quantity: readyLeaseLimit },
    });
  }

  function auditReplenish(tenantId, created) {
    auditLog?.record?.({
      eventType: "license_pass_pool_updated",
      accountId: tenantId,
      metadata: { route: "automation-replenish", quantity: created },
    });
  }

  return Object.freeze({
    async setReadyLimit(input) {
      assertEnabled(config);
      assertTenant(config, input.tenantId);
      const data = await licensePass.setReadyLeaseLimitAutomation(input);
      auditLimit(input.tenantId, data.readyLeaseLimit);
      return Object.freeze({
        actor: GROK_LICENSE_PASS_READY_POOL_ACTOR,
        tenantId: input.tenantId,
        widgetId: data.widgetId,
        widgetName: data.widgetName,
        readyLeaseLimit: data.readyLeaseLimit,
        revision: data.revision,
      });
    },
    async replenish(input) {
      assertEnabled(config);
      assertTenant(config, input.tenantId);
      const data = await licensePass.replenishReadyLeasePoolAutomation({
        tenantId: input.tenantId,
        widgetName: input.widgetName,
        maxRounds: input.maxRounds,
        maxCreates: LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE,
      });
      auditReplenish(input.tenantId, data.created);
      return Object.freeze({
        actor: GROK_LICENSE_PASS_READY_POOL_ACTOR,
        tenantId: input.tenantId,
        widgetId: data.widgetId,
        widgetName: data.widgetName,
        created: data.created,
        rounds: data.rounds,
        limited: data.limited === true,
        readyCount: data.readyCount,
        readyLeaseLimit: data.readyLeaseLimit,
      });
    },
  });
}
