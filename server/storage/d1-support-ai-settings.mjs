import { parseStorageKey, deriveStorageKey, sealString, openString } from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";

const SELECT = "SELECT tenant_id, subject_id, revision, payload, updated_at FROM support_ai_settings WHERE tenant_id = ?";
const identity = async row => {
  const bytes = new TextEncoder().encode(JSON.stringify([row.tenant_id, row.subject_id, row.revision, row.updated_at]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `support-ai-settings:v1:${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`;
};
const failed = (code, status = 503) => Object.assign(new Error(code), { code, status });

/** Direct per-request reads: credentials never enter a hydrated/shared cache. */
export function createD1SupportAISettingsStore({ db, storageKey } = {}) {
  if (!db?.prepare) throw failed("LUNA_STORAGE_UNAVAILABLE");
  const key = deriveStorageKey(parseStorageKey(storageKey), "support-ai-settings-v1");
  async function load(tenantId, subjectId) {
    const row = await db.prepare(SELECT).bind(tenantId).first();
    if (!row) return null;
    if (row.subject_id !== subjectId) throw failed("LUNA_OWNER_REQUIRED", 403);
    const value = JSON.parse(await openString(await key, row.payload, await identity(row)));
    if (value.revision !== row.revision || typeof value.enabled !== "boolean" || typeof value.updatedAt !== "string"
      || value.updatedAt !== row.updated_at || !(value.apiKey === null || typeof value.apiKey === "string")) throw failed("LUNA_STORAGE_INVALID");
    return value;
  }
  async function save(tenantId, subjectId, previousRevision, value) {
    const row = { tenant_id: tenantId, subject_id: subjectId, revision: value.revision, updated_at: value.updatedAt };
    const payload = await sealString(await key, JSON.stringify(value), await identity(row));
    const result = previousRevision === null
      ? await db.prepare("INSERT INTO support_ai_settings (tenant_id, subject_id, revision, payload, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tenant_id) DO NOTHING").bind(tenantId, subjectId, value.revision, payload, value.updatedAt).run()
      : await db.prepare("UPDATE support_ai_settings SET revision = ?, payload = ?, updated_at = ? WHERE tenant_id = ? AND subject_id = ? AND revision = ?").bind(value.revision, payload, value.updatedAt, tenantId, subjectId, previousRevision).run();
    if (result?.success === false || result?.meta?.changes !== 1) throw failed("LUNA_SETTINGS_CHANGED", 409);
  }
  async function reservedRuns(tenantId) {
    const row = await db.prepare("SELECT COUNT(*) AS count FROM support_runs WHERE tenant_id = ?").bind(tenantId).first();
    if (!Number.isSafeInteger(row?.count) || row.count < 0) throw failed("LUNA_BUDGET_UNAVAILABLE");
    return row.count;
  }
  const rekeying = rekeyMethods(db, [createRekeyTarget({ db, name: "support_ai_settings", table: "support_ai_settings", key: () => key, columns: [{ name: "payload", aad: identity }] })]);
  return Object.freeze({ load, save, reservedRuns, ...rekeying });
}
