import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASELINES, assertBaselineAncestor, frozenConfig, checkLiveBaseline, hash, sealPair, sourceIdentity, verifyPackage } from './license-pass-release-package.mjs';

const expectedPins = {
  production: {
    source: '8f20c45ec6c1449cef82982dfa52c4ad4dac4b77', tree: '7a4fda25b245f3ea6402231cce9d10905ab5acbe',
    version: '4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315',
    config: 'f0ee57762b0c8150572b920efe2d85f63fed411c618553ceb4334aa080fcd445',
    metadata: '642233a391c44b143760484f7a20582bddd876df25e889f8ba9e71c126d388e8',
  },
  beta: {
    source: '7bc7f0da73887a76b6a1a8b818db7421ed99d912', tree: '486e386a76ddb2058b56fd8b605e71aa79778e56',
    version: '693a4bda-d9be-457e-8f6b-448ca94c7ba0',
    config: 'd95e237d1011519fa8e049ad3037f43fc052281db8231e106a54d13fef07069b',
    metadata: 'd555d9f8394b04b614676459d64e1f5106c4bd4406263b5e037e8fbc1a8beac7',
  },
};
const base = channel => {
  const pin = BASELINES[channel];
  const vars = {
    OWNER_BETA_CONTEXT_72H_ENABLED: '1',
    NODEHUB_LICENSE_PASS_ISSUING: '0',
    NODEHUB_LICENSE_PASS_WRITES_FROZEN: '1',
    NODEHUB_RELEASE_SHA: pin.source,
    UNETWORK_ALLOWED_ORIGINS: channel === 'beta' ? 'https://beta.unetworknodes.io' : 'https://manage.unetworknodes.io',
  };
  if (channel === 'beta') Object.assign(vars, {
    NODEHUB_BETA_NETWORK_ACCESS: 'exact-ip',
    // RFC 5737 documentation-only address for a local fixture; never an operator IP.
    NODEHUB_BETA_ALLOWED_IPS: JSON.stringify(['192.0.2.1']),
    NODEHUB_COMMUNITY_BACKGROUND: '0', NODEHUB_REVIEWED_MESSAGING: '0',
    UNETWORK_LIVE_MESSAGING: '0', UNETWORK_LIVE_MUTATIONS: '0', OWNER_BETA_OCR_ENABLED: '1',
  });
  return {
    name: channel === 'production' ? 'nodehub' : 'nodehub-staging',
    main: `/old/${pin.entry}.js`, assets: { binding: 'ASSETS', directory: '/old/dist', run_worker_first: true },
    vars, d1_databases: pin.databases.map(db => ({ ...db, migrations_dir: '/old/migrations' })),
    routes: structuredClone(pin.routes), services: structuredClone(pin.services), queues: structuredClone(pin.queues),
    triggers: { crons: [...pin.crons] }, workers_dev: pin.workersDev,
    ...(Object.hasOwn(pin, 'previewUrls') ? { preview_urls: pin.previewUrls } : {}),
  };
};

function git(cwd, args, input) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', input });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
function rawCommit(cwd, tree, parents, message) {
  const identity = 'Release Test <release-test@example.invalid> 1 +0000';
  const headers = [`tree ${tree}`, ...parents.map(parent => `parent ${parent}`), `author ${identity}`, `committer ${identity}`].join('\n');
  return git(cwd, ['hash-object', '-t', 'commit', '-w', '--stdin'], `${headers}\n\n${message}\n`);
}

test('production and beta source/version/config/metadata pins match the reviewed receipts', () => {
  for (const channel of ['production', 'beta']) {
    for (const key of Object.keys(expectedPins[channel])) assert.equal(BASELINES[channel][key], expectedPins[channel][key], `${channel} ${key} pin drift`);
  }
  assert.equal(BASELINES.production.entry, 'owner-manual-production-worker');
  assert.equal(BASELINES.beta.entry, 'owner-beta-application-worker');
});

test('bounded ancestry proves baseline membership and stops at a shallow baseline boundary', () => {
  const root = mkdtempSync(join(tmpdir(), 'lp-ancestry-test-'));
  try {
    git(root, ['init', '-q']);
    const tree = git(root, ['mktree'], '');
    // This immutable baseline intentionally names a missing parent. The check
    // must stop at the pinned baseline and must not walk into that older history.
    const baseline = rawCommit(root, tree, ['f'.repeat(40)], 'pinned baseline');
    const descendant = rawCommit(root, tree, [baseline], 'candidate');
    assert.equal(assertBaselineAncestor(root, baseline, descendant), true);
    git(root, ['symbolic-ref', 'HEAD', 'refs/heads/candidate']);
    git(root, ['update-ref', 'refs/heads/candidate', descendant]);
    assert.deepEqual(sourceIdentity(root, baseline, { beta: { source: baseline, tree } }), { sha: descendant, tree });
    const unrelated = rawCommit(root, tree, [], 'unrelated root');
    assert.throws(() => assertBaselineAncestor(root, baseline, unrelated), /PINNED_SOURCE_NOT_ANCESTOR/);

    const oneStep = rawCommit(root, tree, [unrelated], 'one step from unrelated root');
    assert.throws(() => assertBaselineAncestor(root, baseline, oneStep, 1), /SOURCE_ANCESTRY_LIMIT_EXCEEDED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('both configs preserve pinned topology and vars while freezing License Pass', () => {
  for (const channel of ['production', 'beta']) {
    const input = base(channel), config = frozenConfig(input, channel, { sha: 'a'.repeat(40) });
    assert.deepEqual(config.routes, input.routes);
    assert.deepEqual(config.services, input.services);
    assert.deepEqual(config.d1_databases, input.d1_databases.map(({ migrations_dir: _ignored, ...db }) => db));
    assert.deepEqual(config.queues, input.queues);
    assert.deepEqual(config.triggers, input.triggers);
    assert.equal(config.workers_dev, input.workers_dev);
    assert.equal(Object.hasOwn(config, 'preview_urls'), Object.hasOwn(input, 'preview_urls'));
    if (Object.hasOwn(input, 'preview_urls')) assert.equal(config.preview_urls, input.preview_urls);
    assert.equal(config.assets.run_worker_first, true);
    assert.equal(config.assets.directory, 'dist');
    assert.deepEqual(config.vars, {
      ...input.vars, NODEHUB_RELEASE_SHA: 'a'.repeat(40),
      NODEHUB_LICENSE_PASS_ISSUING: '0', NODEHUB_LICENSE_PASS_WRITES_FROZEN: '1',
    });
    assert.equal(config.main, `worker/${BASELINES[channel].entry}.js`);
    assert.equal(input.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
  }
  const beta = frozenConfig(base('beta'), 'beta', { sha: 'a'.repeat(40) });
  assert.deepEqual(beta.routes.map(route => route.pattern), ['beta.unetworknodes.io']);
  assert.equal(beta.workers_dev, false);
  assert.equal(beta.preview_urls, false);
  assert.equal(beta.vars.NODEHUB_BETA_NETWORK_ACCESS, 'exact-ip');
  assert.deepEqual(JSON.parse(beta.vars.NODEHUB_BETA_ALLOWED_IPS), ['192.0.2.1']);
  assert.equal(beta.vars.UNETWORK_LIVE_MESSAGING, '0');
  assert.equal(beta.vars.UNETWORK_LIVE_MUTATIONS, '0');
  assert.equal(beta.vars.NODEHUB_COMMUNITY_BACKGROUND, '0');
  assert.equal(beta.vars.NODEHUB_REVIEWED_MESSAGING, '0');
  assert.equal(beta.vars.UNETWORK_ALLOWED_ORIGINS, 'https://beta.unetworknodes.io');
});

test('beta and production remain separate service, database, queue and cron graphs', () => {
  const beta = frozenConfig(base('beta'), 'beta', { sha: 'a'.repeat(40) });
  const production = frozenConfig(base('production'), 'production', { sha: 'b'.repeat(40) });
  assert.deepEqual(beta.d1_databases.map(db => db.database_name), ['nodehub-staging']);
  assert.deepEqual(production.d1_databases.map(db => db.database_name), ['nodehub-production', 'nodehub-staging']);
  assert.deepEqual(beta.services.map(service => service.service), ['nodehub', 'nodehub', 'nodehub']);
  assert.deepEqual(production.services.map(service => service.service), ['nodehub-staging', 'nodehub-staging']);
  assert.deepEqual(beta.queues.producers.map(queue => queue.queue), ['nodehub-staging-automation']);
  assert.deepEqual(beta.queues.consumers, []);
  assert.deepEqual(beta.triggers.crons, []);
  assert.deepEqual(production.queues.producers.map(queue => queue.queue), ['nodehub-automation']);
  assert.deepEqual(production.queues.consumers.map(queue => queue.queue), ['nodehub-automation']);
  assert.deepEqual(production.triggers.crons, ['*/15 * * * *']);
});

test('wrong worker, route, graph and secret values are rejected', () => {
  for (const edit of [
    c => { c.name = 'other'; },
    c => { c.main = '/old/cloudflare-worker.js'; },
    c => { c.vars.NODEHUB_STORAGE_KEY = 'do-not-copy'; },
    c => { c.routes = [{ custom_domain: true, pattern: 'staging.unetworknodes.io' }]; },
    c => { c.workers_dev = !c.workers_dev; },
    c => { c.services = []; },
  ]) {
    const config = base('beta'); edit(config);
    assert.throws(() => frozenConfig(config, 'beta', { sha: 'a'.repeat(40) }));
  }
});

test('beta packaging fails closed on public access, missing exact-IP evidence, workers.dev, previews, or staging routes', () => {
  const edits = [
    c => { c.vars.NODEHUB_BETA_NETWORK_ACCESS = 'public'; },
    c => { delete c.vars.NODEHUB_BETA_ALLOWED_IPS; },
    c => { c.vars.NODEHUB_BETA_ALLOWED_IPS = 'not-json'; },
    c => { c.vars.NODEHUB_BETA_ALLOWED_IPS = JSON.stringify(['192.0.2.1', '192.0.2.1']); },
    c => { c.workers_dev = true; },
    c => { c.preview_urls = true; },
    c => { c.routes.push({ custom_domain: true, pattern: 'staging.unetworknodes.io' }); },
    c => { c.vars.UNETWORK_ALLOWED_ORIGINS = 'https://staging.unetworknodes.io'; },
    c => { c.vars.UNETWORK_LIVE_MUTATIONS = '1'; },
  ];
  for (const edit of edits) {
    const config = base('beta'); edit(config);
    assert.throws(() => frozenConfig(config, 'beta', { sha: 'a'.repeat(40) }));
  }
});

test('unsafe beta baseline fails before sealPair creates output or runs builds', () => {
  const root = mkdtempSync(join(tmpdir(), 'lp-unsafe-beta-preflight-'));
  try {
    const pins = {}, sourceRoots = {}, baselineRoot = join(root, 'baselines');
    mkdirSync(baselineRoot);
    for (const channel of ['production', 'beta']) {
      const sourceRoot = join(root, `${channel}-source`);
      mkdirSync(sourceRoot);
      git(sourceRoot, ['init', '-q']);
      writeFileSync(join(sourceRoot, 'source.txt'), channel);
      git(sourceRoot, ['add', 'source.txt']);
      git(sourceRoot, ['-c', 'user.name=Release Test', '-c', 'user.email=release-test@example.invalid', 'commit', '-q', '-m', 'pinned source']);
      const source = git(sourceRoot, ['rev-parse', 'HEAD']);
      const tree = git(sourceRoot, ['rev-parse', 'HEAD^{tree}']);
      sourceRoots[channel] = sourceRoot;
      const entry = channel === 'production' ? 'owner-manual-production-worker' : 'owner-beta-application-worker';
      const vars = {
        NODEHUB_RELEASE_SHA: source,
        NODEHUB_LICENSE_PASS_ISSUING: '0',
        NODEHUB_LICENSE_PASS_WRITES_FROZEN: '1',
        UNETWORK_ALLOWED_ORIGINS: channel === 'production' ? 'https://manage.unetworknodes.io' : 'https://beta.unetworknodes.io',
      };
      if (channel === 'beta') Object.assign(vars, {
        NODEHUB_BETA_NETWORK_ACCESS: 'public',
        NODEHUB_BETA_ALLOWED_IPS: JSON.stringify(['192.0.2.1']),
        UNETWORK_LIVE_MUTATIONS: '0',
      });
      const config = {
        name: channel === 'production' ? 'nodehub' : 'nodehub-staging',
        main: `/old/${entry}.js`, assets: { binding: 'ASSETS', directory: '/old/dist', run_worker_first: true },
        vars, d1_databases: [], services: [], queues: { producers: [], consumers: [] }, triggers: { crons: [] },
        workers_dev: channel === 'beta',
        routes: channel === 'production'
          ? [{ custom_domain: true, pattern: 'manage.unetworknodes.io' }]
          : [{ custom_domain: true, pattern: 'beta.unetworknodes.io' }, { custom_domain: true, pattern: 'staging.unetworknodes.io' }],
        ...(channel === 'beta' ? { preview_urls: true } : {}),
      };
      const configBytes = JSON.stringify(config);
      const metadata = JSON.stringify({ id: `${channel}-version`, resources: { bindings: Object.entries(vars).map(([name, text]) => ({ name, text, type: 'plain_text' })) } });
      pins[channel] = {
        source, tree, entry, version: `${channel}-version`, config: hash(configBytes), metadata: hash(metadata),
        workersDev: false,
        routes: channel === 'production'
          ? [{ custom_domain: true, pattern: 'manage.unetworknodes.io' }]
          : [{ custom_domain: true, pattern: 'beta.unetworknodes.io' }],
        databases: [], services: [], queues: { producers: [], consumers: [] }, crons: [],
        ...(channel === 'beta' ? { previewUrls: false } : {}),
      };
      writeFileSync(join(baselineRoot, `${channel}-activation.json`), configBytes);
      writeFileSync(join(baselineRoot, `post-${channel}-metadata.json`), metadata);
    }
    const output = join(root, 'must-not-exist');
    assert.throws(() => sealPair({ production: sourceRoots.production, beta: sourceRoots.beta, baselines: baselineRoot, output, pins }), /ROUTES_CHANGED|WORKERS_DEV_CHANGED|BETA_NETWORK_ACCESS/);
    assert.equal(existsSync(output), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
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

test('sealed package rejects rehashed beta access drift, altered content and additional payloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'lp-pair-test-'));
  try {
    const pins = structuredClone(BASELINES), manifest = { schema: 1, channels: {}, files: {} };
    for (const channel of ['production', 'beta']) {
      mkdirSync(join(root, channel));
      const releaseSha = channel === 'production' ? 'b'.repeat(40) : 'a'.repeat(40);
      const input = base(channel), config = JSON.stringify(frozenConfig(input, channel, { sha: releaseSha }));
      const metadata = JSON.stringify({
        id: pins[channel].version,
        resources: { bindings: [
          ...Object.entries(input.vars).map(([name, text]) => ({ name, text, type: 'plain_text' })),
          { name: 'NODEHUB_STORAGE_KEY', type: 'secret_text' },
        ] },
      });
      pins[channel].config = hash(JSON.stringify(base(channel)));
      pins[channel].metadata = hash(metadata);
      writeFileSync(join(root, channel, 'deploy.json'), config);
      writeFileSync(join(root, channel, 'baseline-metadata.json'), metadata);
      manifest.channels[channel] = {
        sha: releaseSha, tree: 'c'.repeat(40), baselineSource: pins[channel].source,
        baselineTree: pins[channel].tree, baselineVersion: pins[channel].version,
        baselineConfig: pins[channel].config, baselineMetadata: pins[channel].metadata,
      };
      manifest.files[`${channel}/deploy.json`] = hash(config);
      manifest.files[`${channel}/baseline-metadata.json`] = hash(metadata);
    }
    const data = JSON.stringify(manifest); writeFileSync(join(root, 'manifest.json'), data);
    verifyPackage(root, hash(data), pins);
    writeFileSync(join(root, 'extra'), 'unreviewed');
    assert.throws(() => verifyPackage(root, hash(data), pins), /FILE_SET/);
    rmSync(join(root, 'extra'));

    const betaConfigPath = join(root, 'beta/deploy.json');
    const tamperedBeta = JSON.parse(readFileSync(betaConfigPath, 'utf8'));
    tamperedBeta.vars.NODEHUB_BETA_NETWORK_ACCESS = 'private';
    const tamperedConfig = JSON.stringify(tamperedBeta);
    writeFileSync(betaConfigPath, tamperedConfig);
    manifest.files['beta/deploy.json'] = hash(tamperedConfig);
    const rehashedManifest = JSON.stringify(manifest);
    writeFileSync(join(root, 'manifest.json'), rehashedManifest);
    assert.throws(() => verifyPackage(root, hash(rehashedManifest), pins), /CONFIG_VARS_DIVERGED_FROM_METADATA|BETA_NETWORK_ACCESS_CHANGED/);

    writeFileSync(join(root, 'beta/deploy.json'), '{}');
    assert.throws(() => verifyPackage(root, hash(rehashedManifest), pins), /FILE_CHANGED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
