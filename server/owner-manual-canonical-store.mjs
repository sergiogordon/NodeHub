import { OWNER_MANUAL_MARKER, OWNER_MANUAL_KEY_PREFIX } from './owner-manual-run-boundary.mjs';
import { parseStorageKey, deriveStorageKey, sealString, openString } from "./storage/cloudflare-crypto.mjs";
import { pilotReservation, supportPilotForTenant } from "./support-pilot-budget.mjs";
import { createD1GuideStore } from "./storage/d1-luna-guides.mjs";

export const OWNER_BETA_ACCOUNT_ID = "acct_0a61587b405e4210b9fce96dbf3b498b";
const OWNER = `'${OWNER_BETA_ACCOUNT_ID}'`;
const GUARD = `EXISTS(SELECT 1 FROM accounts a JOIN organizations o ON o.account_id=a.id JOIN organization_members m ON m.organization_id=o.id AND m.account_id=a.id WHERE a.id=${OWNER} AND a.status='active' AND m.role='owner' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address)`;
const RUN_TOKEN = Symbol("owner-beta-canonical-run-cas");
const RUN_COLUMNS = "tenant_id,run_id,scope_id,idempotency_key,conversation_id,license_id,payload,created_at,updated_at";
const MARKER = OWNER_MANUAL_MARKER;

const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });
const parsed = (text, code) => { try { return JSON.parse(text); } catch { throw fail(code); } };
const id = value => typeof value === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
const boundedJSON = value => {
  const text = JSON.stringify(value);
  if (!text || new TextEncoder().encode(text).length > 65536) throw fail("SUPPORT_RUN_STORAGE_CAPACITY", 400);
  return text;
};
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
const rowIdentity = row => JSON.stringify([row.tenant_id,row.run_id,row.scope_id,row.idempotency_key,row.conversation_id,row.license_id,row.created_at,row.updated_at]);
const runRow = value => ({ tenant_id: value.tenantId, run_id: value.runId, scope_id: value.scopeId, idempotency_key: value.idempotencyKey,
  conversation_id: value.conversationId, license_id: value.licenseId, created_at: value.createdAt, updated_at: value.updatedAt });

/** Internal broker adapters only. Never expose these objects or settings.load
 * over RPC: it supplies the existing credential to the credential-owning runtime.
 * There is no generic SQL, hydration, credential write, knowledge write or refund. */
export function createOwnerManualCanonicalStores({ db, storageKey, now = Date.now, guard = async () => {}, betaAccountId = null } = {}) {
  if (!db?.prepare) throw fail("OWNER_BETA_STORAGE_UNAVAILABLE");
  if (typeof guard !== "function") throw fail("OWNER_BETA_GUARD_INVALID");
  if (betaAccountId !== null && !/^acct_[A-Za-z0-9_-]{32,64}$/.test(betaAccountId)) throw fail("OWNER_MANUAL_ACCOUNT_INVALID",400);
  const rawKey = parseStorageKey(storageKey);
  const settingsKey = deriveStorageKey(rawKey, "support-ai-settings-v1");
  const knowledgeKey = deriveStorageKey(rawKey, "luna-knowledge-v1");
  const runKey = deriveStorageKey(rawKey, "support-runs");
  const stamp = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) throw fail("OWNER_BETA_TIME_INVALID");
    return new Date(value).toISOString();
  };
  function tenant(value) { if (value !== OWNER_BETA_ACCOUNT_ID) throw fail("OWNER_BETA_OWNER_REQUIRED", 403); }
  async function resolveOwner() {
    const row = await db.prepare(`SELECT a.id,a.unetwork_subject,a.wallet_address FROM accounts a WHERE a.id=${OWNER} AND a.status='active' AND ${GUARD}`).first();
    if (!row || !id(row.unetwork_subject) || !/^0x[0-9a-f]{40}$/.test(row.wallet_address)) throw fail("OWNER_BETA_OWNER_REQUIRED", 403);
    return { tenantId: row.id, subjectId: row.unetwork_subject, walletAddress: row.wallet_address };
  }
  async function assertOwner(session) {
    const owner = await resolveOwner();
    if (session?.tenantId !== owner.tenantId || session?.subjectId !== owner.subjectId || typeof session?.walletAddress !== "string" || session.walletAddress.toLowerCase() !== owner.walletAddress) throw fail("OWNER_BETA_OWNER_REQUIRED", 403);
    return owner;
  }
  async function counts() {
    await resolveOwner();
    const day = stamp().slice(0, 10) + "T00:00:00.000Z";
    const end = new Date(Date.parse(day) + 86400000).toISOString();
    const row = await db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN created_at>=? AND created_at<? THEN 1 ELSE 0 END),0) AS daily FROM support_runs WHERE tenant_id=${OWNER} AND ${GUARD}`).bind(day, end).first();
    if (![row?.total,row?.daily].every(value => Number.isSafeInteger(value) && value >= 0)) throw fail("LUNA_BUDGET_UNAVAILABLE");
    return { total: row.total, daily: row.daily };
  }
  const settingsStore = Object.freeze({
    async load(tenantId, subjectId, expectedRevision = null) {
      tenant(tenantId);
      const owner = await resolveOwner();
      if (subjectId !== owner.subjectId) throw fail("OWNER_BETA_OWNER_REQUIRED", 403);
      const row = await db.prepare(`SELECT tenant_id,subject_id,revision,payload,updated_at FROM support_ai_settings WHERE tenant_id=${OWNER} AND subject_id=? AND ${GUARD}`).bind(subjectId).first();
      if (!row) return null;
      if (expectedRevision && expectedRevision !== row.revision) throw fail("LUNA_SETTINGS_CHANGED", 409);
      const aad = "support-ai-settings:v1:" + await digest(JSON.stringify([row.tenant_id,row.subject_id,row.revision,row.updated_at]));
      const value = parsed(await openString(await settingsKey, row.payload, aad), "LUNA_STORAGE_INVALID");
      if (value.revision !== row.revision || value.updatedAt !== row.updated_at || typeof value.enabled !== "boolean" || !(value.apiKey === null || typeof value.apiKey === "string")) throw fail("LUNA_STORAGE_INVALID");
      return value;
    },
    async reservedRuns(tenantId) { tenant(tenantId); return (await counts()).total; },
  });
  const knowledgeStore = Object.freeze({
    async load(tenantId, expectedRevision = null) {
      tenant(tenantId); await resolveOwner();
      const row = await db.prepare(`SELECT revision,payload FROM luna_knowledge WHERE tenant_id=${OWNER} AND ${GUARD}`).first();
      if (!row) return null;
      if (expectedRevision && expectedRevision !== row.revision) throw fail("KNOWLEDGE_CHANGED", 409);
      const chunks = parsed(row.payload, "KNOWLEDGE_STORAGE_INVALID");
      if (!Array.isArray(chunks) || !chunks.length || chunks.length > 120 || chunks.some(value => typeof value !== "string")) throw fail("KNOWLEDGE_STORAGE_INVALID");
      const aad = JSON.stringify(["luna-knowledge-v1", tenantId, row.revision]);
      const key = await knowledgeKey;
      const text = (await Promise.all(chunks.map((value,index) => openString(key, value, aad + ":" + index)))).join("");
      if (new TextEncoder().encode(text).length > 1400000) throw fail("KNOWLEDGE_STORAGE_LIMIT");
      const value = parsed(text, "KNOWLEDGE_STORAGE_INVALID");
      if (value.revision !== row.revision) throw fail("KNOWLEDGE_STORAGE_INVALID");
      return value;
    },
  });
  // Reuse the guide envelope format without exposing the generic adapter's
  // list, file, budget, write, lease or dispatch capabilities. Its only reachable
  // SQL is one of these three owner-guarded parameterized reads.
  const guideLoadSQL = "SELECT revision,payload FROM luna_guide_jobs WHERE tenant_id=? AND id=?";
  const guidePageSQL = "SELECT payload FROM luna_guide_pages WHERE tenant_id=? AND revision=?";
  const guideSectionsSQL = /^SELECT page_revision,ordinal,payload FROM luna_guide_sections WHERE tenant_id=\? AND page_revision IN \(\?(?:,\?){0,39}\) ORDER BY page_revision,ordinal$/;
  const guideDB = {
    prepare(sql) {
      if (sql !== guideLoadSQL && sql !== guidePageSQL && !guideSectionsSQL.test(sql)) throw fail("OWNER_BETA_READ_ONLY",403);
      const guarded = sql.includes(" ORDER BY ") ? sql.replace(" ORDER BY ", ` AND ${GUARD} ORDER BY `) : sql + ` AND ${GUARD}`;
      const statement = db.prepare(guarded);
      return { bind: (tenantId,...values) => { tenant(tenantId); return statement.bind(tenantId,...values); } };
    },
    batch() { throw fail("OWNER_BETA_READ_ONLY",403); },
  };
  const guideReader = createD1GuideStore({db:guideDB,storageKey});
  const guideStore = Object.freeze({
    async load(tenantId,jobId) {
      tenant(tenantId);await resolveOwner();
      if (!id(jobId)) throw fail("GUIDE_COMMAND_INVALID",400);
      return guideReader.load(tenantId,jobId);
    },
    async page(tenantId,revision) {
      tenant(tenantId);await resolveOwner();
      if (!id(revision)) throw fail("GUIDE_COMMAND_INVALID",400);
      return guideReader.page(tenantId,revision);
    },
    async sections(tenantId,refs) {
      tenant(tenantId);await resolveOwner();
      if (!Array.isArray(refs)||refs.length>300||refs.some(ref=>!id(ref?.revision)||!Number.isSafeInteger(ref.sectionCount)||ref.sectionCount<0||ref.sectionCount>100)) throw fail("GUIDE_COMMAND_INVALID",400);
      return guideReader.sections(tenantId,refs);
    },
  });
  async function opened(row) {
    if (!row) return null;
    const value = parsed(await openString(await runKey, row.payload, "support-run:" + await digest(rowIdentity(row))), "SUPPORT_BRAIN_STORAGE_INVALID");
    if (rowIdentity(runRow(value)) !== rowIdentity(row) || value.tenantId !== OWNER_BETA_ACCOUNT_ID) throw fail("SUPPORT_BRAIN_STORAGE_INVALID");
    const owner = await resolveOwner();
    if (value.subjectId !== owner.subjectId) throw fail("OWNER_BETA_OWNER_REQUIRED", 403);
    value[RUN_TOKEN] = row.payload;
    return value;
  }
  async function visible(row) {
    const value = await opened(row);
    if (!value) return null;
    if (!betaAccountId || value.ownerBetaCapability !== MARKER || value.ownerManualBetaAccountId !== betaAccountId || value.ownerBetaSchedulerAuthority) throw fail("SUPPORT_RUN_NOT_FOUND",404);
    return value;
  }
  async function readRun(runId) {
    if (!id(runId)) throw fail("SUPPORT_RUN_ID_INVALID", 400);
    await resolveOwner();
    return db.prepare(`SELECT ${RUN_COLUMNS} FROM support_runs WHERE tenant_id=${OWNER} AND run_id=? AND scope_id NOT LIKE 'community-budget-%' AND ${GUARD}`).bind(runId).first();
  }
  async function sealed(value) {
    const row = runRow(value);
    const text = boundedJSON(value);
    row.payload = await sealString(await runKey, text, "support-run:" + await digest(rowIdentity(row)));
    return row;
  }
  async function validateRun(value) {
    if (value?.purpose === 'community_generation' || value?.scopeId?.startsWith('community-budget-')) throw fail("SUPPORT_RUN_NOT_FOUND",404);
    const owner = await resolveOwner();
    tenant(value?.tenantId);
    if (value.subjectId !== owner.subjectId || ![value.runId,value.scopeId,value.idempotencyKey,value.conversationId,value.licenseId].every(id)
      || ![value.createdAt,value.updatedAt].every(date => typeof date === "string" && Number.isFinite(Date.parse(date)) && new Date(date).toISOString() === date)) throw fail("SUPPORT_RUN_BINDING_INVALID", 409);
    return owner;
  }
  function safe(value) {
    const next={...value};delete next.ownerBetaSchedulerAuthority;
    return { ...next, ownerManualBetaAccountId: betaAccountId, pilotBudget: pilotReservation(OWNER_BETA_ACCOUNT_ID), ownerBetaCapability: MARKER, deliveryPermission: value.deliveryPermission === "prohibited" ? "prohibited" : "copy_only", verifiedSentAt: null };
  }
  function bound(current,value) {
    if (["tenantId","subjectId","runId","scopeId","idempotencyKey","conversationId","licenseId","createdAt","leaseExpiresAt"].some(key => current[key] !== value[key])) throw fail("SUPPORT_RUN_BINDING_INVALID", 409);
    if (current.ownerBetaCapability !== MARKER || current.ownerManualBetaAccountId !== betaAccountId || value.ownerManualBetaAccountId !== undefined && value.ownerManualBetaAccountId !== betaAccountId || current.ownerBetaSchedulerAuthority || value.ownerBetaSchedulerAuthority) throw fail("OWNER_BETA_RUN_REQUIRED", 409);
  }
  const runStore = Object.freeze({
    async getRun(tenantId, runId) { tenant(tenantId); return visible(await readRun(runId)); },
    async findRunByIdempotency(tenantId, scopeId, key) {
      tenant(tenantId); await resolveOwner();
      if (![scopeId,key].every(id)) throw fail("SUPPORT_RUN_BINDING_INVALID", 400);
      return visible(await db.prepare(`SELECT ${RUN_COLUMNS} FROM support_runs WHERE tenant_id=${OWNER} AND scope_id=? AND idempotency_key=? AND scope_id NOT LIKE 'community-budget-%' AND ${GUARD}`).bind(scopeId,key).first());
    },
    async claimRun(value, { maxDailyRuns = 10 } = {}) {
      await validateRun(value);
      if (!betaAccountId || !value.idempotencyKey.startsWith(OWNER_MANUAL_KEY_PREFIX)) throw fail("OWNER_MANUAL_ACCOUNT_INVALID",400);
      if (!Number.isSafeInteger(maxDailyRuns) || maxDailyRuns < 1 || maxDailyRuns > 10 || value.reason !== "RUN_IN_PROGRESS") throw fail("SUPPORT_RUN_DEPENDENCY_INVALID", 400);
      // Date authority comes from this adapter clock, never the candidate row.
      const current = stamp();
      if (value.createdAt.slice(0,10) !== current.slice(0,10) || Date.parse(value.createdAt) > Date.parse(current) || Date.parse(current)-Date.parse(value.createdAt)>300000) throw fail("SUPPORT_RUN_BINDING_INVALID", 409);
      const policy = supportPilotForTenant(OWNER_BETA_ACCOUNT_ID);
      if (policy.maxRuns !== 50 || policy.reservedMicroUsdPerRun !== 100000) throw fail("OWNER_BETA_POLICY_CHANGED");
      const next = safe({ ...value, pilotBudget: pilotReservation(OWNER_BETA_ACCOUNT_ID) });
      const row = await sealed(next), start = current.slice(0,10)+"T00:00:00.000Z", end = new Date(Date.parse(start)+86400000).toISOString();
      await guard({ operation: "claim", runId: value.runId });
      await db.prepare(`INSERT INTO support_runs (${RUN_COLUMNS}) SELECT ?,?,?,?,?,?,?,?,? WHERE ${GUARD} AND EXISTS(SELECT 1 FROM accounts WHERE id=${OWNER} AND unetwork_subject=?) AND (SELECT COUNT(*) FROM support_runs WHERE tenant_id=${OWNER} AND created_at>=? AND created_at<?)<? AND (SELECT COUNT(*) FROM support_runs WHERE tenant_id=${OWNER})<50 ON CONFLICT(tenant_id,scope_id,idempotency_key) DO NOTHING`)
        .bind(row.tenant_id,row.run_id,row.scope_id,row.idempotency_key,row.conversation_id,row.license_id,row.payload,row.created_at,row.updated_at,next.subjectId,start,end,maxDailyRuns).run();
      const claimed = await runStore.findRunByIdempotency(OWNER_BETA_ACCOUNT_ID,value.scopeId,value.idempotencyKey);
      if (!claimed) { const usage = await counts(); throw fail(usage.total >= 50 ? "SUPPORT_RUN_PILOT_LIMIT" : "SUPPORT_RUN_DAILY_LIMIT", 429); }
      return claimed;
    },
    async completeRun(value) {
      await validateRun(value);
      const row = await readRun(value.runId), current = await opened(row);
      if (!current) throw fail("SUPPORT_RUN_NOT_FOUND",404);
      bound(current,value);
      if (current.reason !== "RUN_IN_PROGRESS") return visible(row);
      if (value.reason === "RUN_IN_PROGRESS") throw fail("SUPPORT_RUN_COMPLETION_INVALID",409);
      const next = safe(value), nextRow = await sealed(next);
      await guard({ operation: "complete", runId: value.runId });
      await db.prepare(`UPDATE support_runs SET payload=?,updated_at=? WHERE tenant_id=${OWNER} AND run_id=? AND payload=? AND ${GUARD} AND EXISTS(SELECT 1 FROM accounts WHERE id=${OWNER} AND unetwork_subject=?)`)
        .bind(nextRow.payload,nextRow.updated_at,value.runId,row.payload,value.subjectId).run();
      return visible(await readRun(value.runId));
    },
    async saveRun(value) {
      await validateRun(value);
      const row = await readRun(value.runId), current = await opened(row);
      if (!current) throw fail("SUPPORT_RUN_NOT_FOUND",404);
      bound(current,value);
      if (!value[RUN_TOKEN] || row.payload !== value[RUN_TOKEN] || current.reason === "RUN_IN_PROGRESS") throw fail("SUPPORT_RUN_CHANGED",409);
      const changes = new Set(["decision","finalReply","approvedAt","copiedAt","updatedAt"]);
      if (Object.keys(value).some(key => !changes.has(key) && JSON.stringify(value[key]) !== JSON.stringify(current[key])) || Object.keys(current).some(key => !changes.has(key) && !(key in value))) throw fail("SUPPORT_RUN_BINDING_INVALID",409);
      if (![null,"approved_unchanged","approved_edited","rejected"].includes(value.decision) || !(value.finalReply === null || typeof value.finalReply === "string" && value.finalReply.length <= 5000)
        || [value.approvedAt,value.copiedAt].some(date => date !== null && (typeof date !== "string" || !Number.isFinite(Date.parse(date))))) throw fail("SUPPORT_RUN_FEEDBACK_INVALID",400);
      const nextRow = await sealed(safe(value));
      await guard({ operation: "feedback", runId: value.runId });
      const result = await db.prepare(`UPDATE support_runs SET payload=?,updated_at=? WHERE tenant_id=${OWNER} AND run_id=? AND payload=? AND ${GUARD} AND EXISTS(SELECT 1 FROM accounts WHERE id=${OWNER} AND unetwork_subject=?)`)
        .bind(nextRow.payload,nextRow.updated_at,value.runId,row.payload,value.subjectId).run();
      if (result.meta?.changes !== 1) {await visible(await readRun(value.runId));throw fail("SUPPORT_RUN_CHANGED",409);}
      const saved=await visible(await readRun(value.runId));
      return saved;
    },
  });
  return Object.freeze({ resolveOwner, assertOwner, settingsStore, knowledgeStore, guideStore, runStore, counts });
}
