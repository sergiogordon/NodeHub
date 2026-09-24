import { resolve } from "node:path";
import { assertDurableStoresForPublicHosting } from "./storage/readiness.mjs";

const NODE_DEPLOYMENT = "single-process";
const CLOUDFLARE_DEPLOYMENT = "cloudflare-workers";
const KEY_PATTERN = /^[a-f0-9]{64}$/i;

function isLoopback(hostname) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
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
  if (deployment !== NODE_DEPLOYMENT && deployment !== CLOUDFLARE_DEPLOYMENT) throw new Error("LIVE_MODE_LOCAL_ONLY");
  if (env.NODE_ENV !== "production" || config.mode !== "live") throw new Error("PRODUCTION_MODE_REQUIRED");
  if (config.allowedOrigins.length !== 1) throw new Error("PRODUCTION_SINGLE_ORIGIN_REQUIRED");
  const origin = new URL(config.allowedOrigins[0]);
  if (origin.protocol !== "https:" || isLoopback(origin.hostname)) throw new Error("PRODUCTION_HTTPS_REQUIRED");

  // Reported before the storage shape so a deployment that enables an
  // unapproved write or a demo mode is told that, rather than being told about
  // a missing binding. The two approved provider writes
  // (`licenses.update-alias`, `licenses.save-settings`) are allowed in
  // production: their authority is the per-command source approval plus the
  // `UNETWORK_LIVE_MUTATIONS` opt-in, both enforced at the write site, not a
  // hosting-time refusal. Messaging sends and the local-auth/demo seams stay
  // forbidden here.
  if (config.demoSessionEnabled || config.localAuthEnabled || config.messagingLiveAccepted) throw new Error("PRODUCTION_WRITE_OR_DEMO_MODE_FORBIDDEN");

  if (deployment === CLOUDFLARE_DEPLOYMENT) {
    const db = env.DB;
    if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("PRODUCTION_D1_BINDING_REQUIRED");
    if (!env.AUTOMATION_QUEUE || typeof env.AUTOMATION_QUEUE.send !== "function") throw new Error("PRODUCTION_AUTOMATION_QUEUE_REQUIRED");
    if (typeof env.NODEHUB_STORAGE_KEY !== "string" || !KEY_PATTERN.test(env.NODEHUB_STORAGE_KEY)) throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED");
    // A Worker must never be told to read a filesystem path it cannot own, and
    // a leftover per-store key is the same misconfiguration: the runtime would
    // reject the ambiguity, but the deployment should never get that far.
    for (const name of [
      "NODEHUB_SESSION_STORE_PATH", "NODEHUB_SESSION_STORE_KEY",
      "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_EARNING_HISTORY_KEY",
      "NODEHUB_TENANT_STORE_PATH", "NODEHUB_TENANT_STORE_KEY",
    ]) {
      if (env[name] !== undefined) throw new Error("PRODUCTION_FILESYSTEM_STORAGE_FORBIDDEN");
    }
    // The runtime can be correct while the deployment still is not. Until the
    // tenant directory and observed earning history are durable, the state that
    // access control depends on does not survive an isolate recycle.
    assertDurableStoresForPublicHosting(durableStores);
  } else {
    for (const [path, key] of [
      [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_SESSION_STORE_KEY],
      [env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_EARNING_HISTORY_KEY],
      [env.NODEHUB_TENANT_STORE_PATH, env.NODEHUB_TENANT_STORE_KEY],
    ]) {
      if (typeof path !== "string" || !path.startsWith("/") || !KEY_PATTERN.test(key ?? "")) throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED");
    }
    const storagePaths = [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_TENANT_STORE_PATH];
    if (new Set(storagePaths.map(path => resolve(path))).size !== storagePaths.length) throw new Error("PRODUCTION_STORAGE_PATH_COLLISION");
  }
}
