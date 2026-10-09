import { parseStorageKey,deriveStorageKey,openString } from "./storage/cloudflare-crypto.mjs";
import { createD1GuideStore } from "./storage/d1-luna-guides.mjs";
export const OWNER_BETA_ACCOUNT_ID = "acct_0a61587b405e4210b9fce96dbf3b498b";
const OWNER = `'${OWNER_BETA_ACCOUNT_ID}'`;
const GUARD = `EXISTS(SELECT 1 FROM accounts a JOIN organizations o ON o.account_id=a.id JOIN organization_members m ON m.organization_id=o.id AND m.account_id=a.id WHERE a.id=${OWNER} AND a.status='active' AND m.role='owner' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address)`;
const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });
const parsed = (text, code) => { try { return JSON.parse(text); } catch { throw fail(code); } };
const id = value => typeof value === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
/** Internal broker adapters only. Never expose these objects or settings.load
 * over RPC: it supplies the existing credential to the credential-owning runtime.
 * There is no generic SQL, hydration, credential write, knowledge write or refund. */
export function createCommunityCanonicalStores({ db, storageKey, now = Date.now } = {}) {
  if (!db?.prepare) throw fail("OWNER_BETA_STORAGE_UNAVAILABLE");
  const rawKey = parseStorageKey(storageKey);
  const settingsKey = deriveStorageKey(rawKey, "support-ai-settings-v1");
  const knowledgeKey = deriveStorageKey(rawKey, "luna-knowledge-v1");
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
  return Object.freeze({resolveOwner,assertOwner,settingsStore,knowledgeStore,guideStore});
}
