import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BETA_RELEASE_POLICY, BETA_SERVICE_BINDINGS, readConfig, releaseConfig, sealRelease, verifyRelease } from "./release-artifact.mjs";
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
    assert.deepEqual(verifyRelease(root, sha, hash).betaReleasePolicy, BETA_RELEASE_POLICY);
    assert.throws(() => verifyRelease(root, "c".repeat(40), hash), /SHA_MISMATCH/);
    assert.throws(() => verifyRelease(root, sha, digest), /DIGEST_MISMATCH/);
    writeFileSync(join(root, "extra.js"), "injected");
    assert.throws(() => verifyRelease(root, sha, hash), /FILE_SET_MISMATCH/);
    rmSync(join(root, "extra.js"));
    const asset = readFileSync(join(root, "dist/index.html"));
    writeFileSync(join(root, "dist/index.html"), "changed");
    assert.throws(() => verifyRelease(root, sha, hash), /CONTENT_MISMATCH/);
    writeFileSync(join(root, "dist/index.html"), asset);
    const alteredManifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
    alteredManifest.betaReleasePolicy.retiredHostnames = [];
    writeFileSync(join(root, "manifest.json"), JSON.stringify(alteredManifest));
    assert.throws(() => verifyRelease(root, sha, hash), /DIGEST_MISMATCH/);
    assert.equal(sealRelease(root, sha), hash);
    symlinkSync(join(root, "deployment.json"), join(root, "link.json"));
    assert.throws(() => verifyRelease(root, sha, hash), /SPECIAL_FILE/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("beta config requires an exact-IP gate, its own D1 and preserves production application config", () => {
  const config = readConfig();
  const base = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' };
  const beta = releaseConfig(config, "beta", sha, base);
  assert.equal(beta.workers_dev, false); assert.equal(beta.preview_urls, false);
  assert.deepEqual(beta.triggers.crons, []); assert.deepEqual(beta.queues.consumers, []);
  assert.deepEqual(beta.services, BETA_SERVICE_BINDINGS);
  assert.deepEqual(beta.routes, [{ pattern: "beta.unetworknodes.io", custom_domain: true }]);
  assert.equal(beta.assets.run_worker_first, true);
  assert.equal(beta.vars.NODEHUB_BETA_NETWORK_ACCESS, "exact-ip");
  assert.equal(beta.vars.NODEHUB_BETA_ALLOWED_IPS, '["198.51.100.7"]');
  assert.equal(beta.vars.OWNER_BETA_OCR_ENABLED, "1");
  assert.equal(beta.vars.SUPPORT_KNOWLEDGE_TEXT_ONLY, "0");
  assert.equal(beta.vars.OWNER_COMMUNITY_GENERATION, "1");
  assert.equal(beta.vars.NODEHUB_COMMUNITY_DELIVERY, "0");
  assert.equal(beta.vars.NODEHUB_COMMUNITY_BACKGROUND, "0");
  assert.equal(beta.vars.NODEHUB_BETA_SCHEDULER_ENABLED, "0");
  assert.equal(beta.vars.NODEHUB_LICENSE_PASS_ISSUING, "0");
  assert.equal(beta.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, "1");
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
    assert.throws(() => releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_NETWORK_ACCESS: "exact-ip", NODEHUB_BETA_ALLOWED_IPS: ips }), /EXACT_IPS/);
  }
  const exactIp = releaseConfig(config, "beta", sha, { ...base, NODEHUB_BETA_NETWORK_ACCESS: "exact-ip", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' });
  assert.equal(exactIp.vars.NODEHUB_BETA_ALLOWED_IPS, '["198.51.100.7"]');
  const production = releaseConfig(config, "production", sha, {});
  assert.deepEqual(production.vars, { ...config.env.production.vars, NODEHUB_RELEASE_SHA: sha });
  assert.deepEqual(production.d1_databases, config.env.production.d1_databases);
  assert.deepEqual(production.services, [
    { binding: "OWNER_COMMUNITY_CONTEXT", service: "nodehub-staging", entrypoint: "OwnerCommunityContext" },
    { binding: "OWNER_MANUAL_BETA_CONTEXT", service: "nodehub-staging", entrypoint: "OwnerBetaContext" },
  ]);
  assert.deepEqual(production.queues, config.env.production.queues);
  assert.deepEqual(production.triggers, config.env.production.triggers);
  assert.equal(production.no_bundle, true);
  assert.equal(production.main, beta.main);
});


test("beta config rejects public ingress and retains isolated resources and safety flags", () => {
  const config = readConfig();
  const inputs = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' };
  const exactBeta = releaseConfig(config, "beta", sha, inputs);
  assert.equal(exactBeta.vars.NODEHUB_BETA_NETWORK_ACCESS, "exact-ip");
  assert.equal(exactBeta.vars.NODEHUB_BETA_ALLOWED_IPS, inputs.NODEHUB_BETA_ALLOWED_IPS);
  for (const mode of ["public", "", "PUBLIC", " public", "1", true]) {
    assert.throws(() => releaseConfig(config, "beta", sha, { ...inputs, NODEHUB_BETA_NETWORK_ACCESS: mode }), /NETWORK_ACCESS_INVALID/);
  }
  assert.throws(() => releaseConfig(config, "beta", sha, { ...inputs, NODEHUB_BETA_D1_ID: config.env.production.d1_databases[0].database_id }), /ISOLATED_D1/);
  assert.deepEqual(releaseConfig(config, "production", sha, inputs), releaseConfig(config, "production", sha, {}));
});

test("beta config fails closed on unsafe ingress, staging, cron, queue and asset topology", () => {
  const inputs = { NODEHUB_BETA_D1_ID: "11111111-1111-4111-8111-111111111111", NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7"]' };
  for (const edit of [
    c => { c.env.beta.workers_dev = true; },
    c => { c.env.beta.preview_urls = true; },
    c => { c.env.beta.routes.push({ pattern: "staging.unetworknodes.io", custom_domain: true }); },
    c => { c.env.beta.triggers.crons = ["*/15 * * * *"]; },
    c => { c.env.beta.queues.producers.push({ binding: "EXTRA_QUEUE", queue: "nodehub-automation" }); },
    c => { c.env.beta.queues.consumers = [{ queue: "nodehub-staging-automation" }]; },
    c => { c.env.beta.assets.run_worker_first = false; },
    c => { c.env.beta.vars.UNETWORK_ALLOWED_ORIGINS = "https://staging.unetworknodes.io"; },
    c => { c.env.beta.vars.UNETWORK_LIVE_MUTATIONS = "0"; },
    c => { c.env.beta.vars.UNETWORK_LIVE_MESSAGING = "1"; },
    c => { c.env.beta.vars.NODEHUB_LICENSE_PASS_ISSUING = "1"; },
    c => { c.env.beta.services = []; },
  ]) {
    const config = structuredClone(readConfig());
    edit(config);
    assert.throws(() => releaseConfig(config, "beta", sha, inputs));
  }
  for (const mode of ["public", "", "PUBLIC", " public"]) {
    const env = { NODEHUB_BETA_D1_ID: inputs.NODEHUB_BETA_D1_ID };
    env.NODEHUB_BETA_NETWORK_ACCESS = mode;
    assert.throws(() => releaseConfig(readConfig(), "beta", sha, env));
  }
});
