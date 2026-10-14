import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASELINES, frozenConfig, checkLiveBaseline, hash, verifyPackage } from './license-pass-release-package.mjs';
const base = channel => ({ name: channel === 'production' ? 'nodehub' : 'nodehub-staging', main: `/old/${BASELINES[channel].entry}.js`, assets: { directory: '/old/dist' }, vars: { OWNER_BETA_CONTEXT_72H_ENABLED: '1', NODEHUB_BETA_ALLOWED_IPS: '192.0.2.1' }, d1_databases: [{ binding: 'DB', database_id: 'isolated', migrations_dir: '/old/migrations' }], services: [{ binding: 'PRIVATE', service: 'existing' }] });
test('both environment configs preserve private bindings and context consent while freezing License Pass', () => {
  for (const channel of ['production', 'beta']) {
    const input = base(channel), config = frozenConfig(input, channel, { sha: 'a'.repeat(40) });
    assert.deepEqual(config.services, input.services);
    assert.equal(config.vars.OWNER_BETA_CONTEXT_72H_ENABLED, '1');
    assert.equal(config.workers_dev, false);
    assert.equal(config.vars.NODEHUB_BETA_NETWORK_ACCESS, channel === 'beta' ? 'public' : undefined);
    assert.equal(config.vars.NODEHUB_BETA_ALLOWED_IPS, channel === 'beta' ? undefined : '192.0.2.1');
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_ISSUING, '0');
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
    assert.equal(config.main, `worker/${BASELINES[channel].entry}.js`);
    assert.equal(config.d1_databases[0].migrations_dir, undefined);
    assert.equal(input.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, undefined);
  }
});
test('wrong worker, generic entrypoint and secret values are rejected', () => {
  for (const edit of [c => { c.name = 'other'; }, c => { c.main = '/old/cloudflare-worker.js'; }, c => { c.vars.NODEHUB_STORAGE_KEY = 'do-not-copy'; }]) {
    const config = base('production'); edit(config);
    assert.throws(() => frozenConfig(config, 'production', { sha: 'a'.repeat(40) }));
  }
});
test('live gate rejects stale receipts, changed versions, mixed traffic and binding drift', () => {
  const expected = { id: 'v1', resources: { bindings: [{ name: 'PRIVATE', type: 'service' }] } };
  const receipt = { observedAt: new Date(1000000).toISOString(), activeVersion: 'v1', version: structuredClone(expected), allTrafficOnVersion: true };
  checkLiveBaseline(receipt, expected, 1000000);
  assert.throws(() => checkLiveBaseline(receipt, expected, 1400000), /STALE/);
  for (const edit of [r => { r.activeVersion = 'v2'; }, r => { r.allTrafficOnVersion = false; }, r => { r.version.resources.bindings = []; }]) {
    const changed = structuredClone(receipt); edit(changed);
    assert.throws(() => checkLiveBaseline(changed, expected, 1000000));
  }
});
test('sealed package rejects altered content and additional payloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'lp-pair-test-'));
  try {
    const manifest = { schema: 1, channels: {}, files: {} };
    for (const channel of ['production', 'beta']) {
      mkdirSync(join(root, channel));
      manifest.channels[channel] = { baselineSource: BASELINES[channel].source };
      const data = JSON.stringify(frozenConfig(base(channel), channel, { sha: 'a'.repeat(40) }));
      writeFileSync(join(root, channel, 'deploy.json'), data);
      manifest.files[`${channel}/deploy.json`] = hash(data);
    }
    const data = JSON.stringify(manifest); writeFileSync(join(root, 'manifest.json'), data);
    verifyPackage(root, hash(data));
    writeFileSync(join(root, 'extra'), 'unreviewed');
    assert.throws(() => verifyPackage(root, hash(data)), /FILE_SET/);
    rmSync(join(root, 'extra'));
    writeFileSync(join(root, 'beta/deploy.json'), '{}');
    assert.throws(() => verifyPackage(root, hash(data)), /FILE_CHANGED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
