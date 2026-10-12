import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  PRODUCTION_BASELINE_SHA, PRODUCTION_D1, PRODUCTION_SERVICE_BINDINGS,
  assertProductionBaselineAncestry, assertProductionEntryPoint, ownerBetaProductionArtifactConfigs, productionWranglerBuildConfig, readProductionConfig, sealProductionRelease,
} from './owner-beta-production-artifact.mjs';

const exportsBundle = `
class OwnerManualDraftApi {}
class OwnerBetaOCR {}
class OwnerCommunityApi {}
export { OwnerManualDraftApi, OwnerBetaOCR, OwnerCommunityApi };
export default {};
`;

function packageFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'owner-beta-production-artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dist'));
  mkdirSync(join(root, 'worker'));
  writeFileSync(join(root, 'dist/index.html'), '<main>Production baseline</main>');
  writeFileSync(join(root, 'worker/cloudflare-worker.js'), exportsBundle);
  writeFileSync(join(root, 'deployment.json'), JSON.stringify(readProductionConfig()));
  const sha = 'a'.repeat(40), digest = sealProductionRelease(root, sha);
  return { root, sha, digest };
}

test('production package validates the existing RPCs and preserves the production resource graph', t => {
  const { root, sha, digest } = packageFixture(t);
  const exports = assertProductionEntryPoint(join(root, 'worker/cloudflare-worker.js'));
  for (const name of ['OwnerManualDraftApi', 'OwnerBetaOCR', 'OwnerCommunityApi']) assert.equal(exports.has(name), true);
  const { app } = ownerBetaProductionArtifactConfigs({ root, sha, digest });
  assert.equal(app.name, 'nodehub');
  assert.equal(app.main, join(root, 'worker/cloudflare-worker.js'));
  assert.equal(app.assets.directory, join(root, 'dist'));
  assert.deepEqual(app.services, PRODUCTION_SERVICE_BINDINGS);
  assert.deepEqual(app.d1_databases, PRODUCTION_D1);
  assert.deepEqual(app.triggers.crons, ['*/15 * * * *']);
  assert.equal(app.queues.producers[0].queue, 'nodehub-automation');
  assert.equal(app.queues.consumers[0].queue, 'nodehub-automation');
  assert.equal(app.vars.NODEHUB_RELEASE_SHA, sha);
  assert.equal(app.vars.OWNER_MANUAL_BETA_ENABLED, '1');
  assert.equal(app.vars.OWNER_BETA_OCR_ENABLED, '1');
  assert.equal(app.vars.OWNER_COMMUNITY_GENERATION, '1');
  assert.equal(app.vars.NODEHUB_COMMUNITY_DELIVERY, '0');
  assert.equal(app.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
  assert.equal(Object.hasOwn(app.vars, 'NODEHUB_STORAGE_KEY'), false);
  assert.equal(Object.hasOwn(app.d1_databases[0], 'migrations_dir'), false);
  assert.equal(Object.hasOwn(app.d1_databases[1], 'migrations_dir'), false);
});

test('production source keeps the pinned baseline on its first-parent chain for follow-up fixes', () => {
  const candidate = '1'.repeat(40), fix = '2'.repeat(40);
  assert.equal(assertProductionBaselineAncestry(`${fix}\n${candidate}\n${PRODUCTION_BASELINE_SHA}`), true);
  assert.throws(() => assertProductionBaselineAncestry(`${fix}\n${candidate}\n${'3'.repeat(40)}`), /PRODUCTION_BASELINE_REQUIRED/);
  assert.throws(() => assertProductionBaselineAncestry(`${fix}\n${candidate}`), /PRODUCTION_BASELINE_REQUIRED/);
});

test('production release manifest pins its source and every packaged byte', t => {
  const { root, sha, digest } = packageFixture(t);
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.channel, 'production');
  assert.equal(manifest.sha, sha);
  assert.equal(manifest.baselineSha, PRODUCTION_BASELINE_SHA);
  assert.match(digest, /^[a-f0-9]{64}$/);
  writeFileSync(join(root, 'worker/cloudflare-worker.js'), 'tampered');
  assert.throws(() => ownerBetaProductionArtifactConfigs({ root, sha, digest }), /CONTENT_MISMATCH/);
});

test('production bundle is rejected when one of the existing named RPC exports is missing', t => {
  const root = mkdtempSync(join(tmpdir(), 'owner-beta-production-entrypoint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, 'worker.js');
  writeFileSync(bundle, 'class OwnerManualDraftApi {} export { OwnerManualDraftApi };');
  assert.throws(() => assertProductionEntryPoint(bundle), /PRODUCTION_RPC_ENTRYPOINT_EXPORTS_INVALID/);
});

test('production dry-run uses fresh output assets and does not resolve production migrations', () => {
  const config = productionWranglerBuildConfig(readProductionConfig(), '/tmp/fresh-owner-beta-assets');
  assert.equal(config.assets.directory, '/tmp/fresh-owner-beta-assets');
  assert.equal(config.env.production.assets.directory, '/tmp/fresh-owner-beta-assets');
  assert.deepEqual(config.env.production.d1_databases.map(({ binding }) => binding), ['DB', 'BETA_PROOF_DB']);
  assert.equal(config.env.production.d1_databases.some(database => Object.hasOwn(database, 'migrations_dir')), false);
});

test('production config fails closed if the preserved context binding is retargeted', t => {
  const { root, sha } = packageFixture(t);
  const configPath = join(root, 'deployment.json');
  const deployment = JSON.parse(readFileSync(configPath, 'utf8'));
  deployment.env.production.services[1].service = 'nodehub-owner-beta-api';
  writeFileSync(configPath, JSON.stringify(deployment));
  const digest = sealProductionRelease(root, sha);
  assert.throws(() => ownerBetaProductionArtifactConfigs({ root, sha, digest }), /PRODUCTION_OWNER_TOPOLOGY_INVALID/);
});
