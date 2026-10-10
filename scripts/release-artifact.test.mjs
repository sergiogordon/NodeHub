import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig, releaseConfig, sealRelease, verifyRelease } from "./release-artifact.mjs";
import { assertHumanBetaAcceptance } from "./beta-promotion-gate.mjs";

const sha = "a".repeat(40), digest = "b".repeat(64);
test("promotion requires Sergio's recorded approval for the exact SHA and digest", () => {
  const approved = { state: "approved", user: { login: "sergiogordon", type: "User" }, environments: [{ name: "production" }], comment: `accept-beta ${sha} ${digest}` };
  assert.doesNotThrow(() => assertHumanBetaAcceptance([approved], { sha, digest }));
  for (const changed of [
    { state: "rejected" }, { user: { login: "agent", type: "User" } }, { user: { login: "sergiogordon", type: "Bot" } },
    { environments: [{ name: "beta" }] }, { comment: "tests passed" }, { comment: `accept-beta ${"c".repeat(40)} ${digest}` },
    { comment: `accept-beta ${sha} ${"c".repeat(64)}` },
  ]) assert.throws(() => assertHumanBetaAcceptance([{ ...approved, ...changed }], { sha, digest }), /EXPLICIT_HUMAN/);
  assert.throws(() => assertHumanBetaAcceptance([], { sha, digest }), /EXPLICIT_HUMAN/);
});

test("sealed release refuses changed bytes, SHA/digest substitution, extra files and links", () => {
  const root = mkdtempSync(join(tmpdir(), "nodehub-release-"));
  try {
    mkdirSync(join(root, "worker")); mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "worker/cloudflare-worker.js"), "export default {};");
    writeFileSync(join(root, "dist/index.html"), "<html></html>");
    writeFileSync(join(root, "deployment.json"), "{}");
    const hash = sealRelease(root, sha);
    assert.equal(verifyRelease(root, sha, hash).sha, sha);
    assert.throws(() => verifyRelease(root, "c".repeat(40), hash), /SHA_MISMATCH/);
    assert.throws(() => verifyRelease(root, sha, digest), /DIGEST_MISMATCH/);
    writeFileSync(join(root, "extra.js"), "injected");
    assert.throws(() => verifyRelease(root, sha, hash), /FILE_SET_MISMATCH/);
    rmSync(join(root, "extra.js"));
    const asset = readFileSync(join(root, "dist/index.html"));
    writeFileSync(join(root, "dist/index.html"), "changed");
    assert.throws(() => verifyRelease(root, sha, hash), /CONTENT_MISMATCH/);
    writeFileSync(join(root, "dist/index.html"), asset);
    symlinkSync(join(root, "deployment.json"), join(root, "link.json"));
    assert.throws(() => verifyRelease(root, sha, hash), /SPECIAL_FILE/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("beta requires its own D1 and exact IPs; production application configuration is preserved", () => {
  const config = readConfig();
  const base = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' };
  const beta = releaseConfig(config, "beta", sha, base);
  assert.equal(beta.workers_dev, false); assert.equal(beta.preview_urls, false);
  assert.deepEqual(beta.triggers.crons, []); assert.deepEqual(beta.queues.consumers, []);
  assert.equal(beta.assets.run_worker_first, true);
  assert.equal(beta.vars.NODEHUB_BETA_ALLOWED_IPS, base.NODEHUB_BETA_ALLOWED_IPS);
  const unsetOptional = releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_WORKER_NAME: "", NODEHUB_BETA_QUEUE_NAME: "" });
  assert.equal(unsetOptional.name, "nodehub-beta");
  assert.equal(unsetOptional.queues.producers[0].queue, "nodehub-beta-automation");
  const reuse = releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_WORKER_NAME: "nodehub-staging", NODEHUB_BETA_QUEUE_NAME: "nodehub-staging-automation", NODEHUB_BETA_D1_NAME: "nodehub-staging", NODEHUB_BETA_D1_ID: "22222222-2222-4222-8222-222222222222" });
  assert.equal(reuse.name, "nodehub-staging");
  assert.equal(reuse.queues.producers[0].queue, "nodehub-staging-automation");
  assert.equal(reuse.d1_databases[0].database_id, "22222222-2222-4222-8222-222222222222");
  assert.equal(reuse.d1_databases[0].database_name, "nodehub-staging");
  assert.deepEqual(reuse.triggers.crons, []);
  assert.deepEqual(reuse.queues.consumers, []);
  assert.throws(() => releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_D1_NAME: config.env.production.d1_databases[0].database_name }), /DATABASE_NAME/);
  for (const denied of [{ NODEHUB_BETA_WORKER_NAME: "nodehub" }, { NODEHUB_BETA_QUEUE_NAME: "nodehub-automation" }]) {
    assert.throws(() => releaseConfig(config, "beta", sha, { ...base, ...denied }), /RESOURCE_REUSE_SCOPE/);
  }
  for (const id of [undefined, config.env.production.d1_databases[0].database_id, config.d1_databases[0].database_id, "00000000-0000-0000-0000-000000000000"]) {
    assert.throws(() => releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_D1_ID: id }), /ISOLATED_D1/);
  }
  for (const ips of [undefined, "[]", '["198.51.100.0/24"]', "true"]) {
    assert.throws(() => releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_ALLOWED_IPS: ips }), /EXACT_IPS/);
  }
  const production = releaseConfig(config, "production", sha, {});
  assert.deepEqual(production.vars, { ...config.env.production.vars, NODEHUB_RELEASE_SHA: sha });
  assert.deepEqual(production.d1_databases, config.env.production.d1_databases);
  assert.deepEqual(production.queues, config.env.production.queues);
  assert.equal(production.no_bundle, true);
  assert.equal(production.main, beta.main);
});


test("public beta config needs explicit network policy and retains isolated resources and safety flags", () => {
  const config = readConfig();
  const inputs = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_NETWORK_ACCESS: "public" };
  const publicBeta = releaseConfig(config, "beta", sha, inputs);
  assert.equal(publicBeta.vars.NODEHUB_BETA_NETWORK_ACCESS, "public");
  assert.equal(Object.hasOwn(publicBeta.vars, "NODEHUB_BETA_ALLOWED_IPS"), false);
  const exactBeta = releaseConfig(config, "beta", sha, { ...inputs, NODEHUB_BETA_NETWORK_ACCESS: "exact-ip", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' });
  const expected = structuredClone(exactBeta);
  expected.vars.NODEHUB_BETA_NETWORK_ACCESS = "public";
  delete expected.vars.NODEHUB_BETA_ALLOWED_IPS;
  assert.deepEqual(publicBeta, expected);
  for (const mode of ["", "PUBLIC", " public", "1", true]) {
    assert.throws(() => releaseConfig(config, "beta", sha, { ...inputs, NODEHUB_BETA_NETWORK_ACCESS: mode }), /NETWORK_ACCESS_INVALID/);
  }
  assert.throws(() => releaseConfig(config, "beta", sha, { ...inputs, NODEHUB_BETA_D1_ID: config.env.production.d1_databases[0].database_id }), /ISOLATED_D1/);
  assert.deepEqual(releaseConfig(config, "production", sha, inputs), releaseConfig(config, "production", sha, {}));
});
