import { ProviderError } from "./provider-http.mjs";
import { parseGrokBotSecret } from "./ulo-reply-hmac.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";
import { normalizeLicenseManagement } from "./license-management.mjs";

/**
 * Signed lease extension for Grok Bot.
 *
 * Authentication matches the other `/api/automation/*` HMAC routes: the caller
 * proves `NODEHUB_GROK_BOT_HMAC_SECRET`, names an allowlisted tenant, and this
 * service uses that tenant's stored provider session (`requireTenantSession`).
 * It never accepts a browser cookie or a caller-supplied access token.
 *
 * The only provider write is `lease_extension_extend`. Revoke, request,
 * approve, decline, cancel, and transfer are not represented in the body.
 *
 * A nonzero extension cost needs Serg's approval before this route may submit
 * it. The reviewed Extend Lease modal does not quote a price, so an absent
 * cost is that contract and is treated as zero. Any reported nonzero amount
 * is returned and the provider call is refused.
 */
export const GROK_LEASE_EXTEND_ROUTE = "/api/automation/leases/extend";
export const GROK_LEASE_EXTEND_ACTOR = "grok-bot";
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,80}$/;
const COST_FIELDS = Object.freeze([
  "priceMicros", "costMicros", "feeMicros", "extensionCostMicros", "extensionPriceMicros",
  "price", "cost", "fee", "extensionCost", "extensionPrice",
]);

export function grokLeaseExtendConfig(env = {}) {
  const allowedHmacTenantIds = typeof env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS === "string"
    ? [...new Set(env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS.split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value)))].slice(0, 32)
    : [];
  return Object.freeze({
    grokSecret: parseGrokBotSecret(env.NODEHUB_GROK_BOT_HMAC_SECRET),
    allowedHmacTenantIds: Object.freeze(allowedHmacTenantIds),
    enabled: env.NODEHUB_GROK_LEASE_EXTEND === "1",
  });
}

function exactKeys(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("LEASE_EXTEND_BODY_INVALID", 400);
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some(key => !allowed.has(key))) throw new ProviderError("LEASE_EXTEND_BODY_INVALID", 400);
}

export function parseGrokLeaseExtendBody(body) {
  exactKeys(body, new Set(["tenantId", "licenseId", "durationMonths", "preview", "idempotencyKey"]));
  if (typeof body.tenantId !== "string" || !ACCOUNT_ID.test(body.tenantId)) throw new ProviderError("ULO_REPLY_TENANT_INVALID", 400);
  if (typeof body.licenseId !== "string" || !LICENSE_ID.test(body.licenseId)) throw new ProviderError("LEASE_EXTEND_LICENSE_INVALID", 400);
  const preview = body.preview === undefined ? false : body.preview;
  if (typeof preview !== "boolean") throw new ProviderError("LEASE_EXTEND_BODY_INVALID", 400);
  const durationMonths = body.durationMonths === undefined ? 12 : body.durationMonths;
  if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 12) throw new ProviderError("LEASE_EXTEND_DURATION_INVALID", 400);
  if (!preview) {
    if (typeof body.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(body.idempotencyKey)) throw new ProviderError("LEASE_EXTEND_IDEMPOTENCY_INVALID", 400);
  } else if (body.idempotencyKey !== undefined && (typeof body.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(body.idempotencyKey))) {
    throw new ProviderError("LEASE_EXTEND_IDEMPOTENCY_INVALID", 400);
  }
  return Object.freeze({
    tenantId: body.tenantId,
    licenseId: body.licenseId,
    durationMonths,
    preview,
    idempotencyKey: body.idempotencyKey ?? null,
  });
}

export function parseGrokLeaseExtendQuery(params) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? "");
  const allowed = new Set(["tenantId", "licenseId", "idempotencyKey"]);
  for (const key of search.keys()) {
    if (!allowed.has(key) || search.getAll(key).length !== 1) throw new ProviderError("LEASE_EXTEND_REQUEST_INVALID", 400);
  }
  if (!search.get("tenantId") || !search.get("licenseId")) throw new ProviderError("LEASE_EXTEND_REQUEST_INVALID", 400);
  const tenantId = search.get("tenantId");
  const licenseId = search.get("licenseId");
  if (!ACCOUNT_ID.test(tenantId)) throw new ProviderError("ULO_REPLY_TENANT_INVALID", 400);
  if (!LICENSE_ID.test(licenseId)) throw new ProviderError("LEASE_EXTEND_LICENSE_INVALID", 400);
  const idempotencyKey = search.get("idempotencyKey");
  if (idempotencyKey !== null && !IDEMPOTENCY_KEY.test(idempotencyKey)) throw new ProviderError("LEASE_EXTEND_IDEMPOTENCY_INVALID", 400);
  return Object.freeze({ tenantId, licenseId, idempotencyKey });
}

function costToken(value) {
  if (value === 0 || value === 0n) return 0n;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "bigint") return value;
  if (typeof value === "string" && /^-?\d{1,18}$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

/**
 * Reported extension price across the license row, the lease record, and the
 * provider response. Missing fields are the reviewed no-quote contract.
 * A value that is present and not an integer zero is not free.
 */
export function extensionCost(sources) {
  let reported = false;
  for (const source of sources) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    for (const field of COST_FIELDS) {
      if (!Object.hasOwn(source, field) || source[field] == null || source[field] === "") continue;
      reported = true;
      const parsed = costToken(source[field]);
      if (parsed === null || parsed !== 0n) {
        return Object.freeze({ reported: true, micros: parsed === null ? null : parsed.toString(), zero: false });
      }
    }
  }
  return Object.freeze({ reported, micros: "0", zero: true });
}

export function addUtcMonths(value, months) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return null;
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString();
}

function assertEnabled(config) {
  // This is its own reviewed gate, `NODEHUB_GROK_LEASE_EXTEND=1`. It does not
  // change `providerWritesOptedIn` or the wallet confirm path, which stay
  // loopback-only. A nonzero reported cost still refuses the provider call.
  if (!config?.enabled) throw new ProviderError("LEASE_EXTEND_DISABLED", 503);
  const command = getLeaseWriteCommand("lease.extension.extend");
  if (!command || command.liveAccepted !== true) throw new ProviderError("LEASE_EXTEND_DISABLED", 503);
  return command;
}

function assertTenant(config, tenantId) {
  if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
  if (!config.allowedHmacTenantIds?.includes(tenantId)) throw new ProviderError("ULO_REPLY_TENANT_FORBIDDEN", 403);
}

export function createGrokLeaseExtend({
  liveData,
  requireTenantSession,
  authorizeAccount,
  request,
  store,
  config = grokLeaseExtendConfig({}),
  auditLog = null,
  now = Date.now,
} = {}) {
  if (!liveData || typeof liveData.readAuthenticatedSource !== "function") throw new Error("LEASE_EXTEND_LIVE_DATA_INVALID");
  if (typeof requireTenantSession !== "function" || typeof authorizeAccount !== "function" || typeof request !== "function" || !store) {
    throw new Error("LEASE_EXTEND_DEPENDENCY_INVALID");
  }

  function audit(tenantId, state, durationMonths) {
    auditLog?.record?.({
      eventType: "grok_lease_extended",
      accountId: tenantId,
      metadata: { state, durationMonths },
    });
  }

  async function readSource(session, source, extra) {
    try {
      return await liveData.readAuthenticatedSource(session, source, undefined, extra);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("LEASE_EXTEND_UPSTREAM_FAILED", 502);
    }
  }

  async function loadLicense(session, licenseId) {
    const identities = await readSource(session, "licenses.ids");
    const identity = Array.isArray(identities) ? identities.find(row => row?.id === licenseId) : null;
    if (!identity) throw new ProviderError("LEASE_EXTEND_LICENSE_NOT_OWNED", 404);
    const rows = await readSource(session, "licenses.list", { licenseId });
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== licenseId) throw new ProviderError("LEASE_EXTEND_LICENSE_NOT_OWNED", 404);
    const row = rows[0];
    if (typeof row.ownerWalletAddress !== "string" || row.ownerWalletAddress.toLowerCase() !== String(session.walletAddress ?? "").toLowerCase()) {
      throw new ProviderError("LEASE_EXTEND_LICENSE_NOT_OWNED", 403);
    }
    const lease = await readSource(session, "lease.id-by-license", { licenseId }).catch(error => {
      if (error.status === 401) throw error;
      return null;
    });
    const management = normalizeLicenseManagement({
      licenseId,
      row,
      identity,
      settings: null,
      lease,
      observedAt: new Date(now()).toISOString(),
      nowMs: now(),
    });
    return { management, costSources: [identity, row, lease] };
  }

  function assertActive(management) {
    if (management.isBound !== true) throw new ProviderError("LEASE_EXTEND_NOT_BOUND", 409);
    if (management.isLeased !== true || !management.lease?.endAt) throw new ProviderError("LEASE_EXTEND_NOT_LEASED", 409);
    const end = Date.parse(management.lease.endAt);
    if (!Number.isFinite(end) || end <= now()) throw new ProviderError("LEASE_EXPIRED", 409);
    return management.lease.endAt;
  }

  async function sessionFor(tenantId) {
    assertTenant(config, tenantId);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    if (session?.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    return session;
  }

  function view(management, cost) {
    return Object.freeze({
      tenantId: null,
      licenseId: management.licenseId,
      bound: management.isBound === true,
      leased: management.isLeased === true,
      leaseEndAt: management.lease?.endAt ?? null,
      cost,
    });
  }

  async function preview(input) {
    assertEnabled(config);
    const session = await sessionFor(input.tenantId);
    const { management, costSources } = await loadLicense(session, input.licenseId);
    const currentLeaseEndAt = assertActive(management);
    const cost = extensionCost(costSources);
    return Object.freeze({
      preview: true,
      action: "extend",
      tenantId: input.tenantId,
      licenseId: input.licenseId,
      durationMonths: input.durationMonths,
      bound: true,
      leased: true,
      currentLeaseEndAt,
      proposedLeaseEndAt: addUtcMonths(currentLeaseEndAt, input.durationMonths),
      cost,
      changed: false,
      actor: GROK_LEASE_EXTEND_ACTOR,
    });
  }

  async function extend(input) {
    const command = assertEnabled(config);
    if (command.bodyKeys.length !== 2 || command.bodyKeys[0] !== "p_licenseId" || command.bodyKeys[1] !== "p_durationMonths") {
      throw new ProviderError("LEASE_EXTEND_DISABLED", 503);
    }
    const session = await sessionFor(input.tenantId);
    const loaded = await loadLicense(session, input.licenseId);
    const previousLeaseEndAt = assertActive(loaded.management);
    const cost = extensionCost(loaded.costSources);
    const proposedLeaseEndAt = addUtcMonths(previousLeaseEndAt, input.durationMonths);
    const reserved = await store.reserve({
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      licenseId: input.licenseId,
      durationMonths: input.durationMonths,
      previousLeaseEndAt,
      costReported: cost.reported,
      costMicros: cost.micros ?? "0",
      now: now(),
    });
    if (reserved.state === "replay") {
      return Object.freeze({
        ...reserved.record,
        preview: false,
        action: "extend",
        idempotentReplay: true,
        refused: reserved.record.status === "rejected",
      });
    }
    if (reserved.state !== "reserved") throw new ProviderError("LEASE_EXTEND_IN_PROGRESS", 409);
    if (!cost.zero) {
      // A nonzero cost needs Serg's approval. Do not call the provider.
      const rejected = await store.finish(reserved.id, {
        status: "rejected",
        resultState: "rejected",
        leaseEndAt: null,
        errorCode: "LEASE_EXTEND_COST_UNAPPROVED",
        costReported: true,
        costMicros: cost.micros ?? "unparsed",
      }, now());
      audit(input.tenantId, "rejected", input.durationMonths);
      return Object.freeze({ ...rejected, preview: false, action: "extend", idempotentReplay: false, refused: true });
    }
    const submitting = await store.markSubmitting(reserved.id, now());
    if (!submitting) throw new ProviderError("LEASE_EXTEND_IN_PROGRESS", 409);
    const providerResponse = await request(command.path, {
      method: command.method,
      accessToken: session.accessToken,
      body: { p_licenseId: input.licenseId, p_durationMonths: input.durationMonths },
    }).catch(() => null);
    const responseCost = extensionCost([providerResponse]);
    if (!responseCost.zero) {
      const rejected = await store.finish(reserved.id, {
        status: "rejected",
        resultState: "rejected",
        leaseEndAt: null,
        errorCode: "LEASE_EXTEND_COST_UNAPPROVED",
        costReported: true,
        costMicros: responseCost.micros ?? "unparsed",
      }, now());
      audit(input.tenantId, "rejected", input.durationMonths);
      return Object.freeze({ ...rejected, preview: false, action: "extend", idempotentReplay: false, refused: true });
    }
    const leaseEndAt = await loadLicense(session, input.licenseId)
      .then(reread => reread.management.lease?.endAt ?? null)
      .catch(() => null);
    // Same instant check as the wallet readback. The provider may return
    // `+00:00` or extra fractional seconds; textual equality would record a
    // successful extension as unconfirmed.
    const previousMs = Date.parse(previousLeaseEndAt);
    const nextMs = Date.parse(leaseEndAt ?? "");
    const expectedMs = Date.parse(proposedLeaseEndAt ?? "");
    const verified = Number.isFinite(previousMs) && Number.isFinite(nextMs) && Number.isFinite(expectedMs)
      && nextMs > previousMs && nextMs === expectedMs;
    const record = await store.finish(reserved.id, {
      status: verified ? "verified" : "unconfirmed",
      resultState: verified ? "verified" : "unconfirmed",
      leaseEndAt,
      errorCode: verified ? null : "LEASE_EXTEND_UNCONFIRMED",
      costReported: cost.reported,
      costMicros: "0",
    }, now());
    audit(input.tenantId, record.status, input.durationMonths);
    return Object.freeze({
      ...record,
      preview: false,
      action: "extend",
      idempotentReplay: false,
      proposedLeaseEndAt,
      refused: false,
    });
  }

  async function read(input) {
    assertEnabled(config);
    const session = await sessionFor(input.tenantId);
    const { management, costSources } = await loadLicense(session, input.licenseId);
    const record = await store.read({
      tenantId: input.tenantId,
      licenseId: input.licenseId,
      idempotencyKey: input.idempotencyKey,
    });
    const current = view(management, extensionCost(costSources));
    return Object.freeze({
      ...current,
      tenantId: input.tenantId,
      record,
    });
  }

  return Object.freeze({ preview, extend, read });
}
