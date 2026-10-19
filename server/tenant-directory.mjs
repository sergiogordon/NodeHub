import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { isAbsoluteStorageFilePath, writePrivateFileSync } from "./private-file.mjs";
import { dirname } from "node:path";
import { checkEntitlement, DEFAULT_PLAN_ID, effectivePlanId, getPlanDefinition, planIdForSubscriptionStatus, publicEntitlements, usagePeriod } from "./entitlements.mjs";

const PERSISTED_VERSION = 1;
const MAX_PERSISTED_BYTES = 16 * 1024 * 1024;
const MAX_TENANTS = 10_000;
const MAX_BILLING_EVENTS = 50_000;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const ORGANIZATION_ID = /^org_[A-Za-z0-9_-]{32,64}$/;
const SUBJECT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const WALLET_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BILLING_EVENT_ID = /^[A-Za-z0-9_.:-]{1,255}$/;

export class TenantDirectoryError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.name = "TenantDirectoryError";
    this.code = code;
    this.status = status;
  }
}

function assertSubjectId(value) {
  if (typeof value !== "string" || !SUBJECT_ID.test(value)) throw new TenantDirectoryError("TENANT_SUBJECT_INVALID", 401);
  return value;
}

export function normalizeTenantWallet(value) {
  if (typeof value !== "string" || !WALLET_ADDRESS.test(value)) throw new TenantDirectoryError("TENANT_WALLET_INVALID", 401);
  return value.toLowerCase();
}

function bindingKey(subjectId, walletAddress) {
  return `${assertSubjectId(subjectId)}:${normalizeTenantWallet(walletAddress)}`;
}

function accountId() {
  return `acct_${randomUUID().replaceAll("-", "")}`;
}

function organizationId() {
  return `org_${randomUUID().replaceAll("-", "")}`;
}

function nowIso(now) {
  const timestamp = typeof now === "function" ? now() : now;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new TenantDirectoryError("TENANT_TIME_INVALID", 500);
  return date.toISOString();
}

function clone(value) {
  return structuredClone(value);
}

function assertTenantRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (typeof value.accountId !== "string" || !ACCOUNT_ID.test(value.accountId)) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (typeof value.organizationId !== "string" || !ORGANIZATION_ID.test(value.organizationId)) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!SUBJECT_ID.test(value.owner?.subjectId ?? "") || !WALLET_ADDRESS.test(value.owner?.walletAddress ?? "")) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (typeof value.plan !== "string" || !getPlanDefinition(value.plan)) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!["active", "suspended"].includes(value.status)) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!value.subscription || typeof value.subscription !== "object") throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!Array.isArray(value.members) || value.members.length < 1 || value.members.length > 100) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (value.members.some(member => !["owner", "admin"].includes(member?.role))) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!value.members.some(member => member.subjectId === value.owner.subjectId && normalizeTenantWallet(member.walletAddress) === normalizeTenantWallet(value.owner.walletAddress) && member.role === "owner")) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  if (!value.usage || typeof value.usage !== "object" || typeof value.usage.period !== "string" || !Number.isSafeInteger(value.usage.monthlyMessageAssist) || value.usage.monthlyMessageAssist < 0) throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  return {
    accountId: value.accountId,
    organizationId: value.organizationId,
    status: value.status === "suspended" ? "suspended" : "active",
    plan: value.plan,
    subscription: {
      provider: value.subscription.provider ?? null,
      status: value.subscription.status ?? "not_configured",
      customerId: value.subscription.customerId ?? null,
      subscriptionId: value.subscription.subscriptionId ?? null,
      currentPeriodEnd: value.subscription.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: value.subscription.cancelAtPeriodEnd === true,
      updatedAt: value.subscription.updatedAt ?? value.updatedAt,
    },
    owner: { subjectId: value.owner.subjectId, walletAddress: normalizeTenantWallet(value.owner.walletAddress) },
    members: value.members.map(member => ({
      subjectId: assertSubjectId(member.subjectId),
      walletAddress: normalizeTenantWallet(member.walletAddress),
      role: member.role === "admin" ? "admin" : "owner",
    })),
    usage: { period: value.usage.period, monthlyMessageAssist: value.usage.monthlyMessageAssist },
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function assertBillingEventId(value) {
  if (typeof value !== "string" || !BILLING_EVENT_ID.test(value)) throw new TenantDirectoryError("BILLING_EVENT_ID_INVALID", 400);
  return value;
}

function createDirectory({ tenants = new Map(), bindings = new Map(), subjects = new Map(), billingEvents = new Map(), now = Date.now, persistState = () => {} } = {}) {
  const meteredRequests = new Set();

  async function runMetered(session, quantity, work) {
    const id = resolveTenant(session).accountId;
    if (meteredRequests.has(id)) throw new TenantDirectoryError("MESSAGE_ASSIST_IN_PROGRESS", 409);
    meteredRequests.add(id);
    try {
      authorize(session, "message.assist", quantity);
      const { value, consumed } = await work();
      if (!Number.isSafeInteger(consumed) || consumed < 0 || consumed > quantity) throw new TenantDirectoryError("TENANT_USAGE_INVALID", 500);
      if (consumed > 0) transaction(() => consume(session, "monthlyMessageAssist", consumed));
      return value;
    } finally { meteredRequests.delete(id); }
  }
  // Mutations become visible only when persistence succeeds. Restore all indexes
  // as well as records on failure so retries cannot observe phantom grants.
  function transaction(operation) {
    const before = structuredClone({ tenants, bindings, subjects, billingEvents });
    try { return operation(); }
    catch (error) {
      ({ tenants, bindings, subjects, billingEvents } = before);
      throw error;
    }
  }
  function persist() {
    try { persistState(tenants, bindings, subjects, billingEvents); }
    catch { throw new TenantDirectoryError("TENANT_DIRECTORY_STORAGE_UNAVAILABLE", 503); }
  }

  function resolveTenant(session) {
    if (!session || typeof session !== "object") throw new TenantDirectoryError("TENANT_SESSION_INVALID", 401);
    if (typeof session.tenantId !== "string" || !ACCOUNT_ID.test(session.tenantId)) throw new TenantDirectoryError("TENANT_SESSION_MISSING", 401);
    const tenant = tenants.get(session.tenantId);
    if (!tenant) throw new TenantDirectoryError("TENANT_NOT_FOUND", 401);
    const subjectId = assertSubjectId(session.subjectId);
    const walletAddress = normalizeTenantWallet(session.walletAddress);
    const member = tenant.members.find(candidate => candidate.subjectId === subjectId && candidate.walletAddress === walletAddress);
    if (!member || tenant.organizationId !== session.organizationId || tenant.status !== "active") throw new TenantDirectoryError("TENANT_SESSION_BINDING_MISMATCH", 401);
    return tenant;
  }

  function provisionForIdentity({ subjectId, walletAddress }) {
    const normalizedSubject = assertSubjectId(subjectId);
    const normalizedWallet = normalizeTenantWallet(walletAddress);
    const key = bindingKey(normalizedSubject, normalizedWallet);
    const existingId = bindings.get(key);
    if (existingId) {
      const existing = tenants.get(existingId);
      if (!existing) throw new TenantDirectoryError("TENANT_DIRECTORY_INDEX_CORRUPT", 500);
      return clone(existing);
    }
    const subjectTenantId = subjects.get(normalizedSubject);
    if (subjectTenantId) {
      const existing = tenants.get(subjectTenantId);
      if (!existing || existing.owner.walletAddress !== normalizedWallet) throw new TenantDirectoryError("TENANT_SUBJECT_WALLET_CONFLICT", 409);
      return clone(existing);
    }
    if (tenants.size >= MAX_TENANTS) throw new TenantDirectoryError("TENANT_CAPACITY", 429);
    const timestamp = nowIso(now);
    const tenant = {
      accountId: accountId(),
      organizationId: organizationId(),
      status: "active",
      plan: DEFAULT_PLAN_ID,
      subscription: {
        provider: null,
        status: "not_configured",
        customerId: null,
        subscriptionId: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        updatedAt: timestamp,
      },
      owner: { subjectId: normalizedSubject, walletAddress: normalizedWallet },
      members: [{ subjectId: normalizedSubject, walletAddress: normalizedWallet, role: "owner" }],
      usage: { period: usagePeriod(now), monthlyMessageAssist: 0 },
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    tenants.set(tenant.accountId, tenant);
    bindings.set(key, tenant.accountId);
    subjects.set(normalizedSubject, tenant.accountId);
    persist();
    return clone(tenant);
  }

  function ensureSession(session) {
    if (session?.tenantId) {
      const tenant = resolveTenant(session);
      return { tenant: clone(tenant), tenantId: tenant.accountId, organizationId: tenant.organizationId, changed: false };
    }
    const tenant = transaction(() => provisionForIdentity(session ?? {}));
    return { tenant, tenantId: tenant.accountId, organizationId: tenant.organizationId, changed: true };
  }

  function publicSession(session) {
    const tenant = resolveTenant(session);
    const entitlements = publicEntitlements(tenant, now);
    return {
      accountId: tenant.accountId,
      organizationId: tenant.organizationId,
      planId: entitlements.planId,
      subscriptionStatus: tenant.subscription.status,
      entitlements,
    };
  }

  function authorize(session, capability, quantity = 1) {
    const tenant = resolveTenant(session);
    const effectiveTenant = { ...tenant, plan: effectivePlanId(tenant.plan, tenant.subscription.status) };
    const decision = checkEntitlement(effectiveTenant, capability, { quantity, now });
    if (!decision.allowed) throw new TenantDirectoryError(decision.code, decision.code === "PLAN_USAGE_LIMIT_REACHED" ? 429 : 402);
    return decision;
  }

  function consume(session, metric, quantity = 1) {
    if (metric !== "monthlyMessageAssist" || !Number.isSafeInteger(quantity) || quantity < 1) throw new TenantDirectoryError("TENANT_USAGE_INVALID", 400);
    const tenant = resolveTenant(session);
    authorize(session, "message.assist", quantity);
    const period = usagePeriod(now);
    if (tenant.usage.period !== period) tenant.usage = { period, monthlyMessageAssist: 0 };
    tenant.usage.monthlyMessageAssist += quantity;
    tenant.updatedAt = nowIso(now);
    persist();
    return { period, metric, quantity, total: tenant.usage.monthlyMessageAssist };
  }

  function applySubscriptionEvent({ eventId, eventType = "subscription.updated", accountId: targetAccountId, provider = "stripe", status, planId, customerId = null, subscriptionId = null, currentPeriodEnd = null, cancelAtPeriodEnd = false, signedPayloadHash = null, legacyPayloadHash = null }) {
    const normalizedEventId = assertBillingEventId(eventId);
    const digestFor = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
    const stateDigest = digestFor([targetAccountId, provider, status, planId, customerId, subscriptionId, currentPeriodEnd, cancelAtPeriodEnd === true]);
    const legacyStateDigest = digestFor([targetAccountId, provider, status, planId, customerId, subscriptionId, currentPeriodEnd]);
    if ((signedPayloadHash !== null && !/^[a-f0-9]{64}$/.test(signedPayloadHash))
      || (legacyPayloadHash !== null && !/^[a-f0-9]{64}$/.test(legacyPayloadHash))) throw new TenantDirectoryError("BILLING_EVENT_DIGEST_INVALID", 400);
    const digest = signedPayloadHash ?? stateDigest;
    const previous = billingEvents.get(normalizedEventId);
    if (previous) {
      const acceptedDigests = new Set([stateDigest, legacyStateDigest, signedPayloadHash, legacyPayloadHash].filter(Boolean));
      if (previous.accountId !== targetAccountId || (previous.digest && !acceptedDigests.has(previous.digest))) throw new TenantDirectoryError("BILLING_EVENT_CONFLICT", 409);
      return { state: "duplicate", eventId: normalizedEventId, accountId: previous.accountId };
    }
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) throw new TenantDirectoryError("BILLING_TENANT_ID_INVALID", 400);
    const tenant = tenants.get(targetAccountId);
    if (!tenant) throw new TenantDirectoryError("BILLING_TENANT_NOT_FOUND", 404);
    if (typeof planId !== "string" || !getPlanDefinition(planId)) throw new TenantDirectoryError("BILLING_PLAN_INVALID", 400);
    if (typeof eventType !== "string" || !/^(?:customer\.subscription\.(?:created|updated|deleted)|subscription\.updated)$/.test(eventType)) throw new TenantDirectoryError("BILLING_EVENT_TYPE_INVALID", 400);
    if (tenant.subscription.customerId && customerId !== tenant.subscription.customerId) throw new TenantDirectoryError("BILLING_CUSTOMER_MISMATCH", 409);
    if (customerId && [...tenants.values()].some(other => other.accountId !== targetAccountId && other.subscription.customerId === customerId)) throw new TenantDirectoryError("BILLING_CUSTOMER_MISMATCH", 409);
    // Never evict replay protection to make room for new events. A durable
    // database migration is required once this single-process store is full.
    if (billingEvents.size >= MAX_BILLING_EVENTS) throw new TenantDirectoryError("BILLING_EVENT_CAPACITY", 503);
    const timestamp = nowIso(now);
    const statusValue = typeof status === "string" && status ? status : "unknown";
    const replaceableSubscriptionStates = new Set(["not_configured", "canceled", "incomplete_expired"]);
    if (tenant.subscription.subscriptionId && subscriptionId !== tenant.subscription.subscriptionId
      && !replaceableSubscriptionStates.has(tenant.subscription.status)) {
      // Checkout is only offered after a prior subscription is terminal. If a
      // delayed event from that old subscription arrives after a new one is
      // linked, record the event for replay safety without replacing the newer
      // subscription or its entitlements.
      billingEvents.set(normalizedEventId, { accountId: targetAccountId, eventType, processedAt: timestamp, digest });
      persist();
      return { state: "stale", eventId: normalizedEventId, accountId: targetAccountId, subscriptionId: tenant.subscription.subscriptionId };
    }
    tenant.plan = planIdForSubscriptionStatus(planId, statusValue, tenant.plan);
    tenant.subscription = { provider, status: statusValue, customerId, subscriptionId, currentPeriodEnd, cancelAtPeriodEnd: cancelAtPeriodEnd === true, updatedAt: timestamp };
    tenant.updatedAt = timestamp;
    billingEvents.set(normalizedEventId, { accountId: targetAccountId, eventType, processedAt: timestamp, digest });
    persist();
    return { state: "applied", eventId: normalizedEventId, accountId: targetAccountId, planId: tenant.plan, subscriptionStatus: tenant.subscription.status };
  }

  function getTenant(targetAccountId) {
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) throw new TenantDirectoryError("TENANT_ID_INVALID", 400);
    const tenant = tenants.get(targetAccountId);
    if (!tenant) throw new TenantDirectoryError("TENANT_NOT_FOUND", 404);
    return clone(tenant);
  }

  return Object.freeze({
    provisionForIdentity: identity => transaction(() => provisionForIdentity(identity)),
    ensureSession,
    resolveSession: session => clone(resolveTenant(session)),
    publicSession,
    authorize,
    runMetered,
    consume: (...args) => transaction(() => consume(...args)),
    applySubscriptionEvent: event => transaction(() => applySubscriptionEvent(event)),
    findBillingEvent: eventId => {
      const normalizedEventId = assertBillingEventId(eventId);
      const record = billingEvents.get(normalizedEventId);
      return record ? Object.freeze({ eventId: normalizedEventId, accountId: record.accountId, digest: record.digest ?? null }) : null;
    },
    getTenant,
    size: () => tenants.size,
  });
}

function validatePath(filePath) {
  if (!isAbsoluteStorageFilePath(filePath)) throw new Error("TENANT_DIRECTORY_STORAGE_PATH_INVALID");
  try { if (!statSync(dirname(filePath)).isDirectory()) throw new Error(); } catch { throw new Error("TENANT_DIRECTORY_STORAGE_PATH_INVALID"); }
}

function validateKey(encryptionKey) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw new Error("TENANT_DIRECTORY_STORAGE_KEY_INVALID");
}

function load(filePath, encryptionKey) {
  if (!existsSync(filePath)) return { tenants: new Map(), bindings: new Map(), subjects: new Map(), billingEvents: new Map() };
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_PERSISTED_BYTES) throw new Error();
    const envelope = JSON.parse(readFileSync(filePath, "utf8"));
    if (!envelope || envelope.version !== PERSISTED_VERSION || typeof envelope.iv !== "string" || typeof envelope.authTag !== "string" || typeof envelope.ciphertext !== "string") throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const data = JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8"));
    if (!data || !Array.isArray(data.tenants) || !Array.isArray(data.bindings) || !Array.isArray(data.subjects) || !Array.isArray(data.billingEvents) || data.tenants.length > MAX_TENANTS || data.billingEvents.length > MAX_BILLING_EVENTS) throw new Error();
    const tenants = new Map(data.tenants.map(([id, value]) => [id, assertTenantRecord(value)]));
    const bindings = new Map(data.bindings);
    const subjects = new Map(data.subjects);
    const billingEvents = new Map(data.billingEvents);
    if (tenants.size !== data.tenants.length || bindings.size !== data.bindings.length || subjects.size !== data.subjects.length || billingEvents.size !== data.billingEvents.length) throw new Error();
    for (const [id, tenant] of tenants) {
      if (id !== tenant.accountId || bindings.get(bindingKey(tenant.owner.subjectId, tenant.owner.walletAddress)) !== id || subjects.get(tenant.owner.subjectId) !== id) throw new Error();
    }
    for (const [key, id] of bindings) {
      const owner = tenants.get(id)?.owner;
      if (!owner || key !== bindingKey(owner.subjectId, owner.walletAddress)) throw new Error();
    }
    for (const [subjectId, id] of subjects) if (tenants.get(id)?.owner.subjectId !== subjectId) throw new Error();
    for (const [eventId, value] of billingEvents) if (!BILLING_EVENT_ID.test(eventId) || !value || !tenants.has(value.accountId) || typeof value.processedAt !== "string") throw new Error();
    return { tenants, bindings, subjects, billingEvents };
  } catch {
    throw new Error("TENANT_DIRECTORY_STORAGE_INVALID");
  }
}

function persist(filePath, encryptionKey, tenants, bindings, subjects, billingEvents) {
  const data = {
    tenants: [...tenants.entries()],
    bindings: [...bindings.entries()],
    subjects: [...subjects.entries()],
    billingEvents: [...billingEvents.entries()],
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  const envelope = JSON.stringify({ version: PERSISTED_VERSION, iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") });
  if (Buffer.byteLength(envelope, "utf8") > MAX_PERSISTED_BYTES) throw new Error("TENANT_DIRECTORY_STORAGE_TOO_LARGE");
  const temporaryPath = `${filePath}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
  try {
    writePrivateFileSync(temporaryPath, envelope);
    renameSync(temporaryPath, filePath);
  } catch (error) {
    try { unlinkSync(temporaryPath); } catch { /* best effort */ }
    throw error;
  }
}

export function createTenantDirectory(options = {}) {
  return createDirectory(options);
}

export function createEncryptedFileTenantDirectory({ filePath, encryptionKey, now = Date.now } = {}) {
  validatePath(filePath);
  validateKey(encryptionKey);
  const loaded = load(filePath, encryptionKey);
  return createDirectory({ ...loaded, now, persistState: (tenants, bindings, subjects, billingEvents) => persist(filePath, encryptionKey, tenants, bindings, subjects, billingEvents) });
}

export { ACCOUNT_ID, MAX_TENANTS, ORGANIZATION_ID };
