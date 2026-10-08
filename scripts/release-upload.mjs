import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { releaseConfig, verifyRelease } from "./release-artifact.mjs";

export function uploadedVersion(records, name) {
  const uploads = records.filter(record => record.type === "version-upload");
  assert.equal(uploads.length, 1, "ONE_RELEASE_UPLOAD_REQUIRED");
  const upload = uploads[0];
  assert.equal(upload.worker_name, name, "RELEASE_WORKER_MISMATCH");
  assert.match(upload.version_id ?? "", /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  return upload.version_id;
}

export function assertUploadedSecrets(version, channel) {
  const secrets = version.resources?.bindings?.filter(binding => binding.type === "secret_text").map(binding => binding.name) ?? [];
  const expected = channel === "production" ? ["NODEHUB_STORAGE_KEY", "GOOGLE_VISION_SERVICE_ACCOUNT_JSON"] : ["NODEHUB_STORAGE_KEY"];
  assert.ok(expected.every(name => secrets.includes(name)), "RELEASE_EXISTING_SECRETS_MISSING");
  if (channel === "beta") assert.deepEqual(secrets.sort(), expected.sort(), "BETA_UNEXPECTED_SECRET");
}

// Upload only. A separate versions deploy operation changes traffic after the
// release owner checks metadata and all applicable beta/human acceptance gates.
export function uploadRelease({ root, configPath, channel, sha, digest, env = process.env, run = spawnSync }) {
  verifyRelease(root, sha, digest);
  const config = JSON.parse(readFileSync(configPath));
  const expected = releaseConfig(JSON.parse(readFileSync(join(root, "deployment.json"))), channel, sha, env);
  expected.main = resolve(root, expected.main);
  expected.assets.directory = resolve(root, expected.assets.directory);
  expected.d1_databases = expected.d1_databases.map(db => ({ ...db, migrations_dir: resolve("migrations") }));
  assert.ok(isDeepStrictEqual(config, expected), "RELEASE_DEPLOYMENT_CONFIG_DRIFT");
  const temporary = mkdtempSync(join(tmpdir(), "nodehub-upload-"));
  const output = join(temporary, "upload.ndjson");
  const execute = args => {
    const result = run(resolve("node_modules/.bin/wrangler"), args, { encoding: "utf8", env: { ...env, WRANGLER_OUTPUT_FILE_PATH: output }, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(result.status, 0, "RELEASE_WRANGLER_FAILED");
    return result.stdout;
  };
  try {
    // Locked Wrangler's versions upload keeps existing secrets independently
    // of keep-vars. Plain deploy must not be used for these existing Workers.
    execute(["versions", "upload", "--config", configPath, "--no-bundle", "--strict", "--message", `${sha} ${digest}`]);
    const records = readFileSync(output, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const id = uploadedVersion(records, config.name);
    const version = JSON.parse(execute(["versions", "view", id, "--config", configPath, "--json"]));
    assert.equal(version.id, id, "RELEASE_VERSION_MISMATCH");
    assertUploadedSecrets(version, channel);
    verifyRelease(root, sha, digest);
    return id;
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, configPath, channel] = process.argv.slice(2);
  const id = uploadRelease({ root, configPath, channel, sha: process.env.GITHUB_SHA, digest: process.env.RELEASE_DIGEST });
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `version_id=${id}\n`, { flag: "a" });
  console.log(`Uploaded verified ${channel} version ${id}; traffic unchanged.`);
}
