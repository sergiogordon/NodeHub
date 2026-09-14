import { resolve } from "node:path";

// The first hosted release supports one Node process on a persistent volume.
// Multiple replicas require a shared transactional session implementation.
export function assertProductionConfig(env, config) {
  if (env.NODEHUB_DEPLOYMENT !== "single-process") throw new Error("LIVE_MODE_LOCAL_ONLY");
  if (env.NODE_ENV !== "production" || config.mode !== "live") throw new Error("PRODUCTION_MODE_REQUIRED");
  if (config.allowedOrigins.length !== 1) throw new Error("PRODUCTION_SINGLE_ORIGIN_REQUIRED");
  const origin = new URL(config.allowedOrigins[0]);
  if (origin.protocol !== "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) throw new Error("PRODUCTION_HTTPS_REQUIRED");
  for (const [path, key] of [
    [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_SESSION_STORE_KEY],
    [env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_EARNING_HISTORY_KEY],
    [env.NODEHUB_TENANT_STORE_PATH, env.NODEHUB_TENANT_STORE_KEY],
  ]) {
    if (typeof path !== "string" || !path.startsWith("/") || !/^[a-f0-9]{64}$/i.test(key ?? "")) throw new Error("PRODUCTION_ENCRYPTED_STORAGE_REQUIRED");
  }
  const storagePaths = [env.NODEHUB_SESSION_STORE_PATH, env.NODEHUB_EARNING_HISTORY_PATH, env.NODEHUB_TENANT_STORE_PATH];
  if (new Set(storagePaths.map(path => resolve(path))).size !== storagePaths.length) throw new Error("PRODUCTION_STORAGE_PATH_COLLISION");
  if (config.demoSessionEnabled || config.localAuthEnabled || config.messagingLiveAccepted || config.liveMutationsAccepted) throw new Error("PRODUCTION_WRITE_OR_DEMO_MODE_FORBIDDEN");
}
