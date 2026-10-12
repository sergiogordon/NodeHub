import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { assertBetaSafety, normalizeExactIp } from "../server/beta-policy.mjs";

export const BETA_SERVICE_BINDINGS = Object.freeze([
  Object.freeze({ binding: "OWNER_BETA_API", service: "nodehub", entrypoint: "OwnerManualDraftApi" }),
  Object.freeze({ binding: "OWNER_BETA_OCR", service: "nodehub", entrypoint: "OwnerBetaOCR" }),
  Object.freeze({ binding: "OWNER_COMMUNITY_API", service: "nodehub", entrypoint: "OwnerCommunityApi" }),
]);
export const BETA_RELEASE_POLICY = Object.freeze({
  canonicalOrigin: "https://beta.unetworknodes.io",
  retiredHostnames: Object.freeze(["staging.unetworknodes.io"]),
});

export const digest = value => createHash("sha256").update(value).digest("hex");
export function readConfig(path = "wrangler.jsonc") {
  const result = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (result.error) throw new Error("RELEASE_CONFIG_INVALID");
  return result.config;
}
function files(root, prefix = "") {
  return readdirSync(join(root, prefix)).sort().flatMap(name => {
    const path = join(prefix, name), stat = lstatSync(join(root, path));
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error("RELEASE_SPECIAL_FILE_FORBIDDEN");
    return stat.isDirectory() ? files(root, path) : [path];
  });
}
export function sealRelease(root, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("RELEASE_SHA_REQUIRED");
  const paths = files(root).filter(path => path !== "manifest.json");
  if (!paths.includes("dist/index.html") || !paths.includes("worker/cloudflare-worker.js") || !paths.includes("deployment.json")) throw new Error("RELEASE_INCOMPLETE");
  const manifest = { schema: 1, sha, betaReleasePolicy: BETA_RELEASE_POLICY,
    files: Object.fromEntries(paths.map(path => [path, digest(readFileSync(join(root, path)))])) };
  writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return digest(readFileSync(join(root, "manifest.json")));
}
export function verifyRelease(root, sha, expectedDigest) {
  const bytes = readFileSync(join(root, "manifest.json"));
  if (!/^[a-f0-9]{64}$/.test(expectedDigest ?? "") || digest(bytes) !== expectedDigest) throw new Error("RELEASE_MANIFEST_DIGEST_MISMATCH");
  const manifest = JSON.parse(bytes);
  if (manifest.schema !== 1 || manifest.sha !== sha || !/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("RELEASE_SHA_MISMATCH");
  if (JSON.stringify(manifest.betaReleasePolicy) !== JSON.stringify(BETA_RELEASE_POLICY)) throw new Error("BETA_RELEASE_POLICY_MISMATCH");
  const actual = files(root).filter(path => path !== "manifest.json");
  if (JSON.stringify(actual.sort()) !== JSON.stringify(Object.keys(manifest.files).sort())) throw new Error("RELEASE_FILE_SET_MISMATCH");
  for (const path of actual) if (digest(readFileSync(join(root, path))) !== manifest.files[path]) throw new Error("RELEASE_CONTENT_MISMATCH");
  return manifest;
}
export function releaseConfig(config, channel, sha, env = process.env) {
  if (!["beta", "production"].includes(channel)) throw new Error("RELEASE_CHANNEL_INVALID");
  const shape = structuredClone(config.env[channel]);
  const { env: _environments, ...common } = config;
  const result = { ...common, ...shape, main: "worker/cloudflare-worker.js", no_bundle: true,
    assets: { ...shape.assets, directory: "dist" }, vars: { ...shape.vars, NODEHUB_RELEASE_SHA: sha } };
  delete result.$schema;
  // Resources and network policy are action-time inputs, never guessed or copied
  // from production. No provider credential is read or serialized here.
  if (channel === "beta") {
    // The release owner may reuse the already isolated staging Worker and its
    // storage secret/queues after the audit. Never select production resources
    // or require a new persistent credential merely to stand up beta.
    const workerName = env.NODEHUB_BETA_WORKER_NAME || "nodehub-beta";
    const queueName = env.NODEHUB_BETA_QUEUE_NAME || "nodehub-beta-automation";
    if (!["nodehub-beta", "nodehub-staging"].includes(workerName)
      || !["nodehub-beta-automation", "nodehub-staging-automation"].includes(queueName)) throw new Error("BETA_RESOURCE_REUSE_SCOPE_INVALID");
    result.name = workerName;
    result.queues.producers[0].queue = queueName;
    const id = env.NODEHUB_BETA_D1_ID;
    if (!/^[a-f0-9-]{36}$/.test(id ?? "") || /^0{8}-/.test(id) || config.env.production.d1_databases.some(db => db.database_id === id)
      || config.d1_databases.some(db => db.database_id === id)) throw new Error("BETA_ISOLATED_D1_REQUIRED");
    const networkAccess = env.NODEHUB_BETA_NETWORK_ACCESS ?? shape.vars.NODEHUB_BETA_NETWORK_ACCESS ?? "exact-ip";
    if (networkAccess !== "exact-ip") throw new Error("BETA_NETWORK_ACCESS_INVALID");
    let ips;
    try { ips = JSON.parse(env.NODEHUB_BETA_ALLOWED_IPS); } catch { throw new Error("BETA_EXACT_IPS_REQUIRED"); }
    if (!Array.isArray(ips) || !ips.length || ips.length > 4 || ips.some(ip => !normalizeExactIp(ip))) throw new Error("BETA_EXACT_IPS_REQUIRED");
    result.d1_databases[0].database_id = id;
    const databaseName = env.NODEHUB_BETA_D1_NAME || result.d1_databases[0].database_name;
    if (![config.env.beta.d1_databases[0].database_name, config.env.staging.name].includes(databaseName)) throw new Error("BETA_DATABASE_NAME_INVALID");
    result.d1_databases[0].database_name = databaseName;
    result.vars.NODEHUB_BETA_NETWORK_ACCESS = networkAccess;
    result.vars.NODEHUB_BETA_ALLOWED_IPS = JSON.stringify(ips);
    assertBetaSafety(result.vars, { requireServiceBindings: false });
    assertBetaDeploymentTopology(result);
  }
  return result;
}

function assertBetaDeploymentTopology(config) {
  if (config.workers_dev !== false) throw new Error("BETA_WORKERS_DEV_MUST_BE_DISABLED");
  if (config.preview_urls !== false) throw new Error("BETA_PREVIEW_URLS_MUST_BE_DISABLED");
  if (!Array.isArray(config.routes) || config.routes.length !== 1
    || config.routes[0]?.pattern !== "beta.unetworknodes.io"
    || config.routes[0]?.custom_domain !== true
    || Object.keys(config.routes[0]).length !== 2) {
    throw new Error("BETA_CANONICAL_ROUTE_REQUIRED");
  }
  if (config.assets?.run_worker_first !== true) throw new Error("BETA_ASSETS_WORKER_FIRST_REQUIRED");
  if (config.triggers?.crons?.length !== 0) throw new Error("BETA_CRONS_MUST_BE_DISABLED");
  if (config.queues?.consumers?.length !== 0) throw new Error("BETA_QUEUE_CONSUMERS_MUST_BE_DISABLED");
  if (JSON.stringify(config.services ?? []) !== JSON.stringify(BETA_SERVICE_BINDINGS)) throw new Error("BETA_OWNER_SERVICE_TOPOLOGY_INVALID");
  if (config.queues?.producers?.length !== 1
    || config.queues.producers[0]?.binding !== "AUTOMATION_QUEUE"
    || !["nodehub-beta-automation", "nodehub-staging-automation"].includes(config.queues.producers[0]?.queue)) {
    throw new Error("BETA_QUEUE_PRODUCER_TOPOLOGY_INVALID");
  }
  if (config.vars.UNETWORK_ALLOWED_ORIGINS !== "https://beta.unetworknodes.io") {
    throw new Error("BETA_CANONICAL_ORIGIN_REQUIRED");
  }
  const desiredVars = {
    UNETWORK_LIVE_MUTATIONS: "1",
    UNETWORK_LIVE_MESSAGING: "0",
    NODEHUB_REVIEWED_MESSAGING: "0",
    NODEHUB_ACCOUNT_SETTINGS_ENABLED: "1",
    NODEHUB_PUBLIC_DEMO: "0",
    BFF_LOCAL_AUTH: "0",
    BFF_DEMO_SESSION: "0",
    SUPPORT_ASSIST_SELF_SERVICE: "1",
    SUPPORT_KNOWLEDGE_TEXT_ONLY: "0",
    OWNER_BETA_OCR_ENABLED: "1",
    OWNER_COMMUNITY_GENERATION: "1",
    OWNER_BETA_CONTEXT_72H_ENABLED: "1",
    NODEHUB_BETA_SCHEDULER_ENABLED: "0",
    NODEHUB_COMMUNITY_DEFAULT_TENANT_ID: "acct_16cf963c3e7d43ec9c9fb174de9b232c",
    NODEHUB_COMMUNITY_REVIEW_TENANT_ID: "acct_16cf963c3e7d43ec9c9fb174de9b232c",
    NODEHUB_COMMUNITY_BACKGROUND: "0",
    NODEHUB_COMMUNITY_DELIVERY: "0",
    NODEHUB_COMMUNITY_EXECUTOR_APPROVED: "0",
    NODEHUB_LICENSE_PASS_ISSUING: "0",
    NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1",
  };
  if (Object.entries(desiredVars).some(([key, value]) => config.vars[key] !== value)
    || config.vars.NODEHUB_BETA_NETWORK_ACCESS !== "exact-ip"
    || typeof config.vars.NODEHUB_BETA_ALLOWED_IPS !== "string") {
    throw new Error("BETA_OWNER_FEATURE_PROFILE_INVALID");
  }
  let allowedIps;
  try { allowedIps = JSON.parse(config.vars.NODEHUB_BETA_ALLOWED_IPS); } catch { throw new Error("BETA_OWNER_FEATURE_PROFILE_INVALID"); }
  if (!Array.isArray(allowedIps) || !allowedIps.length || allowedIps.length > 4 || allowedIps.some(ip => !normalizeExactIp(ip))) {
    throw new Error("BETA_OWNER_FEATURE_PROFILE_INVALID");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, root = ".release", channel] = process.argv.slice(2);
  const sha = process.env.GITHUB_SHA;
  if (command === "seal") {
    mkdirSync(root, { recursive: true });
    cpSync("dist", join(root, "dist"), { recursive: true });
    writeFileSync(join(root, "deployment.json"), JSON.stringify(readConfig()));
    const hash = sealRelease(root, sha);
    if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `digest=${hash}\n`, { flag: "a" });
    console.log(`Release ${sha} manifest SHA256 ${hash}`);
  } else if (command === "verify" || command === "config") {
    verifyRelease(root, sha, process.env.RELEASE_DIGEST);
    if (command === "config") {
      const target = join(dirname(root), `release-${channel}.json`);
      const config = releaseConfig(JSON.parse(readFileSync(join(root, "deployment.json"))), channel, sha);
      // Wrangler resolves all file paths against the generated config.
      config.main = resolve(root, config.main);
      config.assets.directory = resolve(root, config.assets.directory);
      config.d1_databases = config.d1_databases.map(db => ({ ...db, migrations_dir: resolve("migrations") }));
      writeFileSync(target, JSON.stringify(config, null, 2));
      console.log(`Verified config: ${target}`);
    }
  } else throw new Error("RELEASE_COMMAND_INVALID");
}
