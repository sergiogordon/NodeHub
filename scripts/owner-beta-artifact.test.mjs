import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealRelease, readConfig, BETA_SERVICE_BINDINGS } from './release-artifact.mjs';
import { assertOwnerBetaArtifactBundle, ownerBetaArtifactConfigs, sealOwnerBetaArtifact } from './owner-beta-artifact.mjs';

const validApplicationExports = `
class OwnerBetaContext {}
class OwnerCommunityContext {}
export { OwnerBetaContext, OwnerCommunityContext };
export default {};
`;

test('owner beta artifact rejects HTTP-only or incomplete bundles before sealing', t => {
  const root = mkdtempSync(join(tmpdir(), 'owner-beta-entrypoint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, 'bundle.js');
  writeFileSync(bundle, 'export default {}');
  assert.throws(() => assertOwnerBetaArtifactBundle(bundle), /BETA_ENTRYPOINT_EXPORTS_INVALID/);
  writeFileSync(bundle, 'class OwnerBetaContext {} export { OwnerBetaContext };');
  assert.throws(() => assertOwnerBetaArtifactBundle(bundle), /BETA_ENTRYPOINT_EXPORTS_INVALID/);
  writeFileSync(bundle, validApplicationExports);
  assert.deepEqual([...assertOwnerBetaArtifactBundle(bundle)].sort(), ['OwnerBetaContext', 'OwnerCommunityContext']);
});

test('sealing builds and packages the exact Beta Wrangler entrypoint, with no bundle override', t => {
  const root = mkdtempSync(join(tmpdir(), 'owner-beta-wrangler-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactRoot = join(root, 'artifact');
  mkdirSync(artifactRoot);
  const untrustedBundle = join(root, 'untrusted.js');
  writeFileSync(untrustedBundle, 'export default {}');
  assert.throws(
    () => sealOwnerBetaArtifact({ root: artifactRoot, sha: 'a'.repeat(40), appBundle: untrustedBundle }),
    /BETA_BUNDLE_OVERRIDE_FORBIDDEN/,
  );
  const sha = 'a'.repeat(40);
  const digest = sealOwnerBetaArtifact({ root: artifactRoot, sha });
  const exports = assertOwnerBetaArtifactBundle(join(artifactRoot, 'worker/cloudflare-worker.js'));
  assert.equal(exports.has('OwnerBetaContext'), true);
  assert.equal(exports.has('OwnerCommunityContext'), true);
  const { app } = ownerBetaArtifactConfigs({ root: artifactRoot, sha, digest });
  assert.deepEqual(app.services, BETA_SERVICE_BINDINGS);
});

test('owner beta package uses the named production APIs and keeps public access owner-authenticated', t => {
  const root = mkdtempSync(join(tmpdir(), 'owner-beta-artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['dist', 'worker']) mkdirSync(join(root, path));
  writeFileSync(join(root, 'dist/index.html'), 'local');
  writeFileSync(join(root, 'worker/cloudflare-worker.js'), validApplicationExports);
  writeFileSync(join(root, 'deployment.json'), JSON.stringify(readConfig()));
  const sha = 'a'.repeat(40), digest = sealRelease(root, sha), options = { root, sha, digest };
  const { app } = ownerBetaArtifactConfigs(options);
  assert.equal(app.name, 'nodehub-staging');
  assert.deepEqual(app.services, BETA_SERVICE_BINDINGS);
  assert.equal(app.vars.NODEHUB_BETA_NETWORK_ACCESS, 'public');
  assert.equal(Object.hasOwn(app.vars, 'NODEHUB_BETA_ALLOWED_IPS'), false);
  assert.equal(app.vars.OWNER_BETA_OCR_ENABLED, '1');
  assert.equal(app.vars.SUPPORT_KNOWLEDGE_TEXT_ONLY, '0');
  assert.equal(app.vars.OWNER_COMMUNITY_GENERATION, '1');
  assert.equal(app.vars.NODEHUB_COMMUNITY_DELIVERY, '0');
  assert.equal(app.vars.NODEHUB_COMMUNITY_BACKGROUND, '0');
  assert.equal(app.vars.NODEHUB_LICENSE_PASS_ISSUING, '0');
  assert.equal(app.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
  assert.equal(app.vars.NODEHUB_BETA_SCHEDULER_ENABLED, '1');
  assert.deepEqual(app.triggers.crons, []);
  assert.deepEqual(app.queues.consumers, []);
  assert.equal(app.vars.OWNER_BETA_MANIFEST_SHA256, digest);
  assert.equal(app.no_bundle, true);
  assert.equal(Object.hasOwn(app.d1_databases[0], 'migrations_dir'), false);
  assert.throws(() => ownerBetaArtifactConfigs({ ...options, activateCron: true }), /CRON_ARBITRATION_REQUIRED/);
  assert.throws(() => ownerBetaArtifactConfigs({ ...options, sha: 'b'.repeat(40) }), /SHA_MISMATCH/);
  assert.throws(() => ownerBetaArtifactConfigs({ ...options, networkAccess: 'exact-ip' }), /NETWORK_ACCESS_INVALID/);
  writeFileSync(join(root, 'worker/cloudflare-worker.js'), 'tampered');
  assert.throws(() => ownerBetaArtifactConfigs(options), /CONTENT_MISMATCH/);
});
