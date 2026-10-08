import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readConfig, releaseConfig, sealRelease } from "./release-artifact.mjs";
import { assertUploadedSecrets, uploadedVersion, uploadRelease } from "./release-upload.mjs";

test("upload output binds one exact Worker and a valid new version", () => {
  const record = { type: "version-upload", worker_name: "nodehub", version_id: "12345678-1234-4234-8234-123456789abc" };
  assert.equal(uploadedVersion([record], "nodehub"), record.version_id);
  for (const records of [[], [record, record], [{ ...record, type: "deploy" }], [{ ...record, version_id: "latest" }]]) assert.throws(() => uploadedVersion(records, "nodehub"));
  assert.throws(() => uploadedVersion([record], "nodehub-beta"), /WORKER_MISMATCH/);
});

test("secret metadata preserves production OCR and forbids provider secrets in beta", () => {
  const version = names => ({ resources: { bindings: names.map(name => ({ name, type: "secret_text" })) } });
  assert.doesNotThrow(() => assertUploadedSecrets(version(["NODEHUB_STORAGE_KEY", "GOOGLE_VISION_SERVICE_ACCOUNT_JSON"]), "production"));
  assert.throws(() => assertUploadedSecrets(version(["NODEHUB_STORAGE_KEY"]), "production"), /SECRETS_MISSING/);
  assert.doesNotThrow(() => assertUploadedSecrets(version(["NODEHUB_STORAGE_KEY"]), "beta"));
  assert.throws(() => assertUploadedSecrets(version(["NODEHUB_STORAGE_KEY", "GOOGLE_VISION_SERVICE_ACCOUNT_JSON"]), "beta"), /UNEXPECTED_SECRET/);
  assert.throws(() => assertUploadedSecrets(version([]), "beta"), /SECRETS_MISSING/);
});

test("verified local upload never changes traffic and rejects config drift before network access", () => {
  const root = mkdtempSync(join(tmpdir(), "nodehub-local-upload-"));
  try {
    mkdirSync(join(root, "dist")); mkdirSync(join(root, "worker"));
    writeFileSync(join(root, "dist/index.html"), "<html></html>");
    writeFileSync(join(root, "worker/cloudflare-worker.js"), "export default {};");
    const base = readConfig(), sha = "a".repeat(40);
    writeFileSync(join(root, "deployment.json"), JSON.stringify(base));
    const digest = sealRelease(root, sha), configPath = join(tmpdir(), `nodehub-config-${root.split("/").pop()}.json`);
    try {
      const env = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' };
      const config = releaseConfig(base, "beta", sha, env);
      config.main = resolve(root, config.main); config.assets.directory = resolve(root, config.assets.directory);
      config.d1_databases = config.d1_databases.map(db => ({ ...db, migrations_dir: resolve("migrations") }));
      writeFileSync(configPath, JSON.stringify(config));
      const id = "12345678-1234-4234-8234-123456789abc", calls = [];
      const run = (_cli, args, options) => {
        calls.push(args);
        if (args[1] === "upload") {
          writeFileSync(options.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "version-upload", worker_name: "nodehub-beta", version_id: id }) + "\n");
          return { status: 0, stdout: "Uploaded" };
        }
        return { status: 0, stdout: JSON.stringify({ id, resources: { bindings: [{ type: "secret_text", name: "NODEHUB_STORAGE_KEY" }] } }) };
      };
      const input = { root, configPath, channel: "beta", sha, digest, env, run };
      assert.equal(uploadRelease(input), id);
      assert.deepEqual(calls.map(args => args.slice(0, 2)), [["versions", "upload"], ["versions", "view"]]);
      assert.ok(calls[0].includes("--no-bundle") && calls[0].includes("--strict"));
      assert.ok(!calls[0].includes("--keep-vars") && !calls[0].includes("--secrets-file"));
      config.vars.UNETWORK_LIVE_MUTATIONS = "1";
      writeFileSync(configPath, JSON.stringify(config));
      assert.throws(() => uploadRelease(input), /CONFIG_DRIFT/);
      assert.equal(calls.length, 2);
      writeFileSync(join(root, "dist/index.html"), "injected");
      assert.throws(() => uploadRelease(input), /CONTENT_MISMATCH/);
      assert.equal(calls.length, 2);
    } finally { rmSync(configPath, { force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
