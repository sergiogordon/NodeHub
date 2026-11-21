import { resolve } from "node:path";
import { isAbsoluteStorageFilePath } from "./storage/file-path.mjs";
import { assertDurableStoresForPublicHosting } from "./storage/readiness.mjs";
import { storageKeyFromEnv } from "./storage/cloudflare-crypto.mjs";

const NODE_DEPLOYMENT = "single-process";
const CLOUDFLARE_DEPLOYMENT = "cloudflare-workers";
const VERCEL_DEPLOYMENT = "vercel-functions";
const KEY_PATTERN = /^[a-f0-9]{64}$/i;
const FILESYSTEM_STORE_VARIABLES = Object.freeze([
  "NODEHUB_SESSION_STORE_PATH", "NODEHUB_SESSION_STORE_KEY",
  "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_EARNING_HISTORY_KEY",
  "NODEHUB_TENANT_STORE_PATH", "NODEHUB_TENANT_STORE_KEY",
]);
// Vercel's cron requests carry `Authorization: Bearer ${CRON_SECRET}`; a short
// value is guessable, so the deployment refuses one.
const CRON_SECRET_MIN_LENGTH = 32;

function isLoopback(hostname) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** A hosted libSQL database: `libsql://` or `https://`, never a local file. */
function isRemoteLibsqlUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "libsql:" || url.protocol === "https:") && Boolean(url.host)
      && !url.username && !url.password && !url.search && !isLoopback(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Environment configuration is not sufficient authority for public hosting, so
 * each deployment shape has to prove that it actually has durable shared
 * storage. The Node shape proves it with an encrypted file on a mounted volume;
 * the Cloudflare shape proves it with a D1 binding plus the Worker Secret that
 * encrypts provider tokens before they reach that database.
 */
/**
 * `durableStores` is the only seam here, and it can only ever deny: the
 * readiness constants still decide, and the gate is called on every
 * `cloudflare-workers` check regardless of what is passed. It exists so a test
 * can prove this shape is refused while a store is not durable, which is what
 * keeps the gate from being removed without a failing test.
 */
export function assertProductionConfig(env, config, { durableStores = {} } = {}) {
  const deployment = env.NODEHUB_DEPLOYMENT;
  if (deployment !== NODE_DEPLOYMENT && deployment !== CLOUDFLARE_DEPLOYMENT && deployment !== VERCEL_DEPLOYMENT) throw new Error("LIVE_MODE_LOCAL_ONLY");
  if (env.NODE_ENV !== "production" || config.mode !== "live") throw new Error("PRODUCTION_MODE_REQUIRED");
  if (config.allowedOrigins.length !== 1) throw new Error("PRODUCTION_SINGLE_ORIGIN_REQUIRED");
  const origin = new URL(config.allowedOrigins[0]);
  if (origin.protocol !== "https:" || isLoopback(origin.hostname)) throw new Error("PRODUCTION_HTTPS_REQUIRED");

  // Public hosting stays read-only. Source-controlled command entries and an
  // environment flag are not sufficient authority to send a provider mutation
  // from a production Worker; live writes remain a loopback-only seam until the
  // provider idempotency and readback contract is approved separately.
  if (config.demoSessionEnabled || config.localAuthEnabled || config.messagingLiveAccepted || config.providerWritesOptedIn) throw new Error("PRODUCTION_WRITE_OR_DEMO_MODE_FORBIDDEN");

  if (deployment === CLOUDFLARE_DEPLOYMENT) {
    const db = env.DB;
    if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("PRODUCTION_D1_BINDING_REQUIRED");
    if (!env.AUTOMATION_QUEUE || typeof env.AUTOMATION_QUEUE.send !== "function") throw new Error("PRODUCTION_AUTOMATION_QUEUE_REQUIRED");
    // The old key alone (as before), old and new key during a rotation, or the
    // new key alone after it. A malformed key, or a "rotation" to the same key,
    // is refused here before any request is served.
    try { storageKeyFromEnv(env); } catch { throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED"); }
    // A Worker must never be told to read a filesystem path it cannot own, and
    // a leftover per-store key is the same misconfiguration: the runtime would
    // reject the ambiguity, but the deployment should never get that far.
    for (const name of FILESYSTEM_STORE_VARIABLES) {
      if (env[name] !== undefined) throw new Error("PRODUCTION_FILESYSTEM_STORAGE_FORBIDDEN");
    }
    // The runtime can be correct while the deployment still is not. Until the
    // tenant directory and observed earning history are durable, the state that
    // access control depends on does not survive an isolate recycle.
    assertDurableStoresForPublicHosting(durableStores);
  } else if (deployment === VERCEL_DEPLOYMENT) {
    // Same shape as the Worker, with libSQL (Turso) behind the D1 surface and
    // Vercel Queues behind the queue. `server/runtime/vercel-runtime.mjs`
    // builds `DB` and `AUTOMATION_QUEUE` from these variables.
    const db = env.DB;
    if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("PRODUCTION_D1_BINDING_REQUIRED");
    if (!isRemoteLibsqlUrl(env.TURSO_DATABASE_URL)) throw new Error("PRODUCTION_LIBSQL_URL_REQUIRED");
    if (typeof env.TURSO_AUTH_TOKEN !== "string" || !env.TURSO_AUTH_TOKEN.trim()) throw new Error("PRODUCTION_LIBSQL_TOKEN_REQUIRED");
    if (!env.AUTOMATION_QUEUE || typeof env.AUTOMATION_QUEUE.send !== "function") throw new Error("PRODUCTION_AUTOMATION_QUEUE_REQUIRED");
    // The Vercel host runs on the rotated key (NODEHUB_STORAGE_KEY_NEXT) alone;
    // NODEHUB_STORAGE_KEY is accepted so the shape is checkable before the
    // re-encryption lands. A malformed value in either is refused.
    const keys = [env.NODEHUB_STORAGE_KEY_NEXT, env.NODEHUB_STORAGE_KEY].filter(value => value !== undefined);
    if (keys.length === 0 || keys.some(value => typeof value !== "string" || !KEY_PATTERN.test(value))) throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED");
    if (typeof env.CRON_SECRET !== "string" || env.CRON_SECRET.length < CRON_SECRET_MIN_LENGTH) throw new Error("PRODUCTION_CRON_SECRET_REQUIRED");
    // A Function's filesystem is ephemeral: a store path there would be a
    // write that reports success and persists nothing.
    for (const name of FILESYSTEM_STORE_VARIABLES) {
      if (env[name] !== undefined) throw new Error("PRODUCTION_FILESYSTEM_STORAGE_FORBIDDEN");
    }
    assertDurableStoresForPublicHosting(durableStores);
  } else {
    for (const [path, key] of [
      [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_SESSION_STORE_KEY],
      [env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_EARNING_HISTORY_KEY],
      [env.NODEHUB_TENANT_STORE_PATH, env.NODEHUB_TENANT_STORE_KEY],
    ]) {
      if (!isAbsoluteStorageFilePath(path) || !KEY_PATTERN.test(key ?? "")) throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED");
    }
    const storagePaths = [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_TENANT_STORE_PATH];
    if (new Set(storagePaths.map(path => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path))).size !== storagePaths.length) throw new Error("PRODUCTION_STORAGE_PATH_COLLISION");
  }
}
