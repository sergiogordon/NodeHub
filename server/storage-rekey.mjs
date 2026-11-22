/**
 * Operator-only re-key of every encrypted D1 store, from NODEHUB_STORAGE_KEY
 * (v1 envelopes) to NODEHUB_STORAGE_KEY_NEXT (v2 envelopes).
 *
 * Why it exists: the old storage key cannot be read back out of the Worker
 * (Worker Secrets are write-only), so encrypted rows can only leave Cloudflare
 * after the Worker itself has re-sealed them under a key the operator holds.
 *
 *   POST /api/operator/storage/rekey   one bounded step; resume with `cursor`
 *   GET  /api/operator/storage/rekey   remaining v1 rows per table
 *
 * Both require `Authorization: Bearer <token>` matching the SHA-256 hex in
 * NODEHUB_OPERATOR_REKEY_TOKEN_SHA256, checked with the same constant-time
 * comparison as the operator revoke capability. Unset or malformed, the route
 * is disabled (503). The step refuses to run unless both keys are configured
 * and differ; the status read works in any mode so the new host can prove it
 * holds zero v1 rows. Responses carry table names and counts only: no row
 * values, no key material, and a cursor that is a table name plus a rowid.
 */
import { authenticateOperatorRevoke } from "./license-pass-revoke.mjs";
import { storageKeyFromEnv, storageKeyMode } from "./storage/cloudflare-crypto.mjs";
import { REKEY_DEFAULT_MAX_PAGES, REKEY_DEFAULT_PAGE_SIZE, rekeyStatus, runRekey } from "./storage/d1-rekey.mjs";
import { createD1WalletSessionStore } from "./storage/d1-session-store.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createD1LeaseExtensionStore } from "./storage/d1-lease-extension-store.mjs";
import { createD1SupportAISettingsStore } from "./storage/d1-support-ai-settings.mjs";
import { createD1SupportBrainStore } from "./storage/d1-support-brain-store.mjs";
import { createD1CommunityGenerationBudget } from "./storage/d1-community-generation-budget.mjs";
import { createD1MessagingOutbox } from "./storage/d1-messaging-outbox.mjs";
import { createD1BroadcastCommunityStore } from "./storage/d1-broadcast-community-store.mjs";
import { createD1KnowledgeStore } from "./storage/d1-luna-knowledge.mjs";
import { createD1AgentStore } from "./agent/store.mjs";
import { createD1GuideStore } from "./storage/d1-luna-guides.mjs";

export const STORAGE_REKEY_ROUTE = "/api/operator/storage/rekey";
const MAX_BODY_KEYS = new Set(["cursor", "pageSize", "maxPages"]);

const refusal = (code, status) => Object.assign(new Error(code), { code, status });

/**
 * Every encrypted store's re-key targets, in a fixed order. Stores that hold
 * no envelopes (tenant, audit, fleet scan, license index, earning history,
 * message scan) and the HMAC-only auth security store have nothing to re-key.
 */
export function storageRekeyTargets({ db, storageKey }) {
  const stores = [
    createD1WalletSessionStore({ db, storageKey }),
    createD1LicensePassStore({ db, storageKey }),
    createD1LeaseExtensionStore({ db, storageKey }),
    createD1SupportAISettingsStore({ db, storageKey }),
    createD1SupportBrainStore({ db, storageKey, runsEnabled: false }),
    createD1CommunityGenerationBudget({ db, storageKey }),
    createD1MessagingOutbox({ db, storageKey }),
    createD1BroadcastCommunityStore({ db, storageKey }),
    createD1KnowledgeStore({ db, storageKey }),
    createD1GuideStore({ db, storageKey }),
    createD1AgentStore({ db, storageKey }),
  ];
  return stores.flatMap(store => store.rekeyTargets);
}

function boundedOption(value, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value)) throw refusal("STORAGE_REKEY_REQUEST_INVALID", 400);
  return value;
}

/**
 * Answer one operator request. `readBody` is only called for an authorized
 * POST. Returns `{ status, body }`; never throws.
 */
export async function handleStorageRekeyRequest({ method, authorization, contentType, hasQuery = false, readBody, env = {}, fixture = false }) {
  try {
    if (method !== "GET" && method !== "POST") throw refusal("METHOD_NOT_ALLOWED", 405);
    const auth = await authenticateOperatorRevoke(authorization, env.NODEHUB_OPERATOR_REKEY_TOKEN_SHA256);
    if (auth === "disabled") throw refusal("STORAGE_REKEY_DISABLED", 503);
    if (auth !== "authorized") throw refusal("STORAGE_REKEY_UNAUTHORIZED", 401);
    if (fixture) throw refusal("STORAGE_REKEY_DISABLED", 503);
    if (hasQuery) throw refusal("STORAGE_REKEY_REQUEST_INVALID", 400);
    const db = env.DB;
    if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw refusal("STORAGE_REKEY_STORAGE_UNAVAILABLE", 503);
    let storageKey;
    try { storageKey = storageKeyFromEnv(env); }
    catch (error) { throw refusal(error?.message === "STORAGE_KEY_ROTATION_INVALID" ? "STORAGE_KEY_ROTATION_INVALID" : "STORAGE_KEY_UNAVAILABLE", 503); }
    const mode = storageKeyMode(storageKey);
    const targets = storageRekeyTargets({ db, storageKey });

    if (method === "GET") {
      const status = await rekeyStatus(targets, { db });
      return { status: 200, body: { version: 1, mode, ...status } };
    }

    // Re-keying needs the old key to open v1 and a different new key to seal
    // v2. `storageKeyFromEnv` already refused a new key equal to the old one.
    if (mode !== "rotating") throw refusal("STORAGE_REKEY_REQUIRES_BOTH_KEYS", 409);
    if (!/^application\/json(?:;|$)/i.test(contentType ?? "")) throw refusal("STORAGE_REKEY_REQUEST_INVALID", 400);
    let body;
    try { body = await readBody(); } catch { throw refusal("STORAGE_REKEY_REQUEST_INVALID", 400); }
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(field => !MAX_BODY_KEYS.has(field))) throw refusal("STORAGE_REKEY_REQUEST_INVALID", 400);
    const result = await runRekey(targets, {
      db,
      cursor: body.cursor ?? null,
      pageSize: boundedOption(body.pageSize, REKEY_DEFAULT_PAGE_SIZE),
      maxPages: boundedOption(body.maxPages, REKEY_DEFAULT_MAX_PAGES),
    });
    const remaining = Object.values(result.tables).reduce((sum, counts) => sum + (Number.isSafeInteger(counts.remaining) ? counts.remaining : 0), 0);
    console.log(JSON.stringify({ event: "storage_rekey_step", done: result.done, pages: result.pages,
      rewritten: Object.values(result.tables).reduce((sum, counts) => sum + counts.rewritten, 0),
      unreadable: Object.values(result.tables).reduce((sum, counts) => sum + counts.unreadable, 0) }));
    return { status: 200, body: { version: 1, mode, ...result, remainingInTouchedTables: remaining } };
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code
      : typeof error?.message === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.message) ? error.message : "STORAGE_REKEY_FAILED";
    const status = Number.isInteger(error?.status) ? error.status : code === "STORAGE_REKEY_CURSOR_INVALID" || code === "STORAGE_REKEY_REQUEST_INVALID" ? 400 : 503;
    return { status, body: { version: 1, error: { code, message: code } } };
  }
}
