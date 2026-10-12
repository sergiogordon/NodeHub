import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeExactIp } from '../server/beta-policy.mjs';

export const BASELINES = {
  production: {
    source: '8f20c45ec6c1449cef82982dfa52c4ad4dac4b77', tree: '7a4fda25b245f3ea6402231cce9d10905ab5acbe',
    version: '4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315', entry: 'owner-manual-production-worker',
    config: 'f0ee57762b0c8150572b920efe2d85f63fed411c618553ceb4334aa080fcd445',
    metadata: '642233a391c44b143760484f7a20582bddd876df25e889f8ba9e71c126d388e8',
    workersDev: false, routes: [{ custom_domain: true, pattern: 'manage.unetworknodes.io' }],
    databases: [
      { binding: 'DB', database_id: 'a271f28f-f14a-4ad4-996a-5da42b46418f', database_name: 'nodehub-production' },
      { binding: 'BETA_PROOF_DB', database_id: '167f457a-fded-49a3-94ab-2d5b00b95869', database_name: 'nodehub-staging' },
    ],
    services: [
      { binding: 'OWNER_MANUAL_BETA_CONTEXT', service: 'nodehub-staging', entrypoint: 'OwnerBetaContext' },
      { binding: 'OWNER_COMMUNITY_CONTEXT', service: 'nodehub-staging', entrypoint: 'OwnerCommunityContext' },
    ],
    queues: {
      producers: [{ binding: 'AUTOMATION_QUEUE', queue: 'nodehub-automation' }],
      consumers: [{ dead_letter_queue: 'nodehub-automation-failed', max_batch_size: 1, max_retries: 8, queue: 'nodehub-automation' }],
    },
    crons: ['*/15 * * * *'],
  },
  beta: {
    source: '7bc7f0da73887a76b6a1a8b818db7421ed99d912', tree: '486e386a76ddb2058b56fd8b605e71aa79778e56',
    version: '693a4bda-d9be-457e-8f6b-448ca94c7ba0', entry: 'owner-beta-application-worker',
    config: 'd95e237d1011519fa8e049ad3037f43fc052281db8231e106a54d13fef07069b',
    metadata: 'd555d9f8394b04b614676459d64e1f5106c4bd4406263b5e037e8fbc1a8beac7',
    // The release package only accepts an explicitly restricted beta origin.
    // Historical/live public and staging settings are deployment blockers.
    workersDev: false,
    routes: [{ custom_domain: true, pattern: 'beta.unetworknodes.io' }],
    databases: [{ binding: 'DB', database_id: '167f457a-fded-49a3-94ab-2d5b00b95869', database_name: 'nodehub-staging' }],
    services: [
      { binding: 'OWNER_BETA_API', service: 'nodehub', entrypoint: 'OwnerManualDraftApi' },
      { binding: 'OWNER_BETA_OCR', service: 'nodehub', entrypoint: 'OwnerBetaOCR' },
      { binding: 'OWNER_COMMUNITY_API', service: 'nodehub', entrypoint: 'OwnerCommunityApi' },
    ],
    queues: { producers: [{ binding: 'AUTOMATION_QUEUE', queue: 'nodehub-staging-automation' }], consumers: [] },
    crons: [], previewUrls: false,
  },
};
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
function run(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, `${command} ${args[0]} failed; inspect local command output separately`);
  return result.stdout.trim();
}
function commitInfo(root, sha) {
  assert.match(sha, /^[0-9a-f]{40}$/, 'INVALID_COMMIT_ID');
  assert.equal(run(root, 'git', ['cat-file', '-t', sha]), 'commit', 'COMMIT_NOT_FOUND');
  const raw = run(root, 'git', ['cat-file', 'commit', sha]);
  const header = raw.slice(0, raw.indexOf('\n\n'));
  const tree = header.match(/^tree ([0-9a-f]{40})$/m)?.[1];
  assert.ok(tree, 'COMMIT_TREE_MISSING');
  return { tree, parents: [...header.matchAll(/^parent ([0-9a-f]{40})$/gm)].map(match => match[1]) };
}
export function assertBaselineAncestor(root, baseline, head, limit = 4096) {
  commitInfo(root, baseline);
  assert.match(head, /^[0-9a-f]{40}$/, 'INVALID_HEAD_COMMIT_ID');
  const pending = [head], visited = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (current === baseline) return true;
    if (visited.has(current)) continue;
    assert.ok(visited.size < limit, 'SOURCE_ANCESTRY_LIMIT_EXCEEDED');
    visited.add(current);
    pending.push(...commitInfo(root, current).parents);
  }
  assert.fail('PINNED_SOURCE_NOT_ANCESTOR');
}
function files(root, prefix = '') {
  return readdirSync(join(root, prefix)).sort().flatMap(name => {
    const path = join(prefix, name), stat = lstatSync(join(root, path));
    assert.ok(!stat.isSymbolicLink(), 'PACKAGE_SYMLINK_FORBIDDEN');
    return stat.isDirectory() ? files(root, path) : [path];
  });
}
export function sourceIdentity(root, baseline, baselines = BASELINES) {
  assert.equal(run(root, 'git', ['status', '--porcelain', '--untracked-files=all']), '', 'SOURCE_NOT_CLEAN');
  const sha = run(root, 'git', ['rev-parse', '--verify', 'HEAD']);
  const pins = Object.values(baselines).find(value => value.source === baseline);
  assert.ok(pins, 'BASELINE_SOURCE_UNPINNED');
  assert.equal(commitInfo(root, baseline).tree, pins.tree, 'BASELINE_SOURCE_TREE_CHANGED');
  assertBaselineAncestor(root, baseline, sha);
  return { sha, tree: commitInfo(root, sha).tree };
}
function assertPinnedTopology(config, channel, baselines = BASELINES) {
  const baseline = baselines[channel];
  assert.deepEqual(config.routes, baseline.routes, 'ROUTES_CHANGED');
  assert.equal(config.workers_dev, baseline.workersDev, 'WORKERS_DEV_CHANGED');
  assert.equal(Object.hasOwn(config, 'preview_urls'), Object.hasOwn(baseline, 'previewUrls'), 'PREVIEW_URL_SETTING_CHANGED');
  if (Object.hasOwn(baseline, 'previewUrls')) assert.equal(config.preview_urls, baseline.previewUrls, 'PREVIEW_URL_SETTING_CHANGED');
  assert.deepEqual((config.d1_databases ?? []).map(({ binding, database_id, database_name }) => ({ binding, database_id, database_name })), baseline.databases, 'DATABASE_BINDINGS_CHANGED');
  assert.deepEqual(config.services ?? [], baseline.services, 'SERVICE_BINDINGS_CHANGED');
  assert.deepEqual(config.queues ?? { producers: [], consumers: [] }, baseline.queues, 'QUEUE_BINDINGS_CHANGED');
  assert.deepEqual(config.triggers?.crons ?? [], baseline.crons, 'CRON_TRIGGERS_CHANGED');
  assert.equal(config.assets?.binding, 'ASSETS', 'ASSETS_BINDING_CHANGED');
  assert.equal(config.assets?.run_worker_first, true, 'ASSETS_WORKER_FIRST_CHANGED');
  if (channel === 'beta') assertBetaNetworkPolicy(config.vars ?? {});
}
function assertBetaNetworkPolicy(vars) {
  assert.equal(vars.NODEHUB_BETA_NETWORK_ACCESS, 'exact-ip', 'BETA_EXACT_IP_REQUIRED');
  assert.equal(vars.UNETWORK_ALLOWED_ORIGINS, 'https://beta.unetworknodes.io', 'BETA_CANONICAL_ORIGIN_REQUIRED');
  assert.equal(vars.UNETWORK_LIVE_MUTATIONS, '0', 'BETA_MUTATIONS_MUST_BE_DISABLED');
  let allowed;
  try { allowed = JSON.parse(vars.NODEHUB_BETA_ALLOWED_IPS ?? ''); } catch { assert.fail('BETA_EXACT_IP_LIST_REQUIRED'); }
  assert.ok(Array.isArray(allowed) && allowed.length > 0 && allowed.length <= 4, 'BETA_EXACT_IP_LIST_REQUIRED');
  const normalized = allowed.map(normalizeExactIp);
  assert.ok(normalized.every(Boolean), 'BETA_EXACT_IP_LIST_INVALID');
  assert.equal(new Set(normalized).size, normalized.length, 'BETA_EXACT_IP_LIST_DUPLICATE');
}
function assertVarsMatchMetadata(config, metadata, channel, releaseSha, baselines = BASELINES) {
  const bindings = metadata.resources?.bindings;
  assert.ok(Array.isArray(bindings), 'BASELINE_METADATA_BINDINGS_MISSING');
  const plainTextBindings = bindings.filter(binding => binding.type === 'plain_text');
  const expected = {};
  for (const binding of plainTextBindings) {
    assert.equal(typeof binding.name, 'string', 'BASELINE_METADATA_VAR_NAME_INVALID');
    assert.equal(typeof binding.text, 'string', 'BASELINE_METADATA_VAR_VALUE_INVALID');
    assert.equal(Object.hasOwn(expected, binding.name), false, 'BASELINE_METADATA_DUPLICATE_VAR');
    expected[binding.name] = binding.text;
  }
  assert.equal(expected.NODEHUB_RELEASE_SHA, baselines[channel].source, 'BASELINE_METADATA_SOURCE_CHANGED');
  expected.NODEHUB_RELEASE_SHA = releaseSha;
  expected.NODEHUB_LICENSE_PASS_ISSUING = '0';
  expected.NODEHUB_LICENSE_PASS_WRITES_FROZEN = '1';
  assert.deepEqual(config.vars ?? {}, expected, 'CONFIG_VARS_DIVERGED_FROM_METADATA');
  if (channel === 'beta') assertBetaNetworkPolicy(config.vars ?? {});
}
export function frozenConfig(baseline, channel, source, baselines = BASELINES) {
  assert.ok(baselines[channel], 'INVALID_CHANNEL');
  const config = structuredClone(baseline);
  assert.equal(config.name, channel === 'production' ? 'nodehub' : 'nodehub-staging', 'WORKER_SCOPE_CHANGED');
  assert.ok(config.main.endsWith(`${baselines[channel].entry}.js`), 'ENTRYPOINT_CHANGED');
  assert.ok(!config.bindings && !config.secrets, 'SECRET_CONFIGURATION_FORBIDDEN');
  assert.ok(!Object.keys(config.vars ?? {}).some(key => /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ACCOUNT_JSON|STORAGE_KEY/.test(key)), 'SECRET_VARIABLE_FORBIDDEN');
  assertPinnedTopology(config, channel, baselines);
  config.main = `worker/${baselines[channel].entry}.js`;
  config.no_bundle = true;
  config.assets.directory = 'dist';
  config.vars = { ...config.vars, NODEHUB_RELEASE_SHA: source.sha, NODEHUB_LICENSE_PASS_ISSUING: '0', NODEHUB_LICENSE_PASS_WRITES_FROZEN: '1' };
  // Deployment never applies schema. Remove inherited local-machine migration paths.
  config.d1_databases = config.d1_databases.map(({ migrations_dir: _ignored, ...db }) => db);
  return config;
}
export function verifyPackage(root, expectedDigest, baselines = BASELINES) {
  const bytes = readFileSync(join(root, 'manifest.json'));
  assert.equal(hash(bytes), expectedDigest, 'PACKAGE_MANIFEST_CHANGED');
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.schema, 1);
  assert.deepEqual(files(root).filter(p => p !== 'manifest.json').sort(), Object.keys(manifest.files).sort(), 'PACKAGE_FILE_SET_CHANGED');
  for (const [path, digest] of Object.entries(manifest.files)) assert.equal(hash(readFileSync(join(root, path))), digest, `PACKAGE_FILE_CHANGED:${path}`);
  for (const channel of ['production', 'beta']) {
    const pins = baselines[channel], channelManifest = manifest.channels[channel];
    assert.equal(channelManifest.baselineSource, pins.source, 'BASELINE_SOURCE_CHANGED');
    assert.equal(channelManifest.baselineTree, pins.tree, 'BASELINE_TREE_CHANGED');
    assert.equal(channelManifest.baselineVersion, pins.version, 'BASELINE_VERSION_CHANGED');
    assert.equal(channelManifest.baselineConfig, pins.config, 'BASELINE_CONFIG_CHANGED');
    assert.equal(channelManifest.baselineMetadata, pins.metadata, 'BASELINE_METADATA_CHANGED');
    assert.match(channelManifest.sha, /^[0-9a-f]{40}$/, 'RELEASE_SOURCE_SHA_INVALID');
    assert.match(channelManifest.tree, /^[0-9a-f]{40}$/, 'RELEASE_SOURCE_TREE_INVALID');
    assert.equal(manifest.files[`${channel}/baseline-metadata.json`], pins.metadata, 'BASELINE_METADATA_CHANGED');
    const config = json(join(root, channel, 'deploy.json'));
    const metadata = json(join(root, channel, 'baseline-metadata.json'));
    assert.equal(metadata.id, pins.version, 'BASELINE_METADATA_VERSION_CHANGED');
    assert.equal(config.main, `worker/${pins.entry}.js`);
    assert.equal(config.vars.NODEHUB_RELEASE_SHA, channelManifest.sha, 'RELEASE_SOURCE_CONFIG_MISMATCH');
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_ISSUING, '0');
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
    assertVarsMatchMetadata(config, metadata, channel, channelManifest.sha, baselines);
    assertPinnedTopology(config, channel, baselines);
  }
  return manifest;
}
export function checkLiveBaseline(receipt, expected, now = Date.now()) {
  const age = now - Date.parse(receipt.observedAt);
  assert.ok(Number.isFinite(age) && age >= 0 && age <= 5 * 60_000, 'LIVE_RECEIPT_STALE');
  assert.equal(receipt.activeVersion, expected.id, 'LIVE_VERSION_CHANGED');
  assert.deepEqual(receipt.version, expected, 'LIVE_METADATA_CHANGED');
  assert.equal(receipt.allTrafficOnVersion, true, 'LIVE_TRAFFIC_NOT_SINGLE_VERSION');
}
export function sealPair({ production, beta, baselines, output, pins = BASELINES }) {
  output = resolve(output);
  assert.ok(!existsSync(output), 'OUTPUT_ALREADY_EXISTS');
  const channels = {};
  // Check both sources and pinned baseline inputs before creating artifacts.
  for (const channel of ['production', 'beta']) {
    const root = resolve(channel === 'production' ? production : beta), baseline = pins[channel];
    const configPath = join(baselines, `${channel}-activation.json`), metadataPath = join(baselines, `post-${channel}-metadata.json`);
    assert.equal(hash(readFileSync(configPath)), baseline.config, 'BASELINE_CONFIG_CHANGED');
    assert.equal(hash(readFileSync(metadataPath)), baseline.metadata, 'BASELINE_METADATA_CHANGED');
    channels[channel] = { ...sourceIdentity(root, baseline.source, pins), baselineSource: baseline.source, baselineTree: baseline.tree, baselineVersion: baseline.version, baselineConfig: baseline.config, baselineMetadata: baseline.metadata, root, configPath, metadataPath };
  }
  // Validate every configuration before creating output or running candidate
  // build scripts. A stale unsafe beta pin must leave no partial package.
  for (const channel of ['production', 'beta']) {
    const identity = channels[channel];
    identity.config = frozenConfig(json(identity.configPath), channel, identity, pins);
    assertVarsMatchMetadata(identity.config, json(identity.metadataPath), channel, identity.sha, pins);
  }
  for (const channel of ['production', 'beta']) {
    const identity = channels[channel], target = join(output, channel);
    mkdirSync(target, { recursive: true });
    const config = identity.config;
    run(identity.root, 'npm', ['run', 'build']);
    cpSync(join(identity.root, 'dist'), join(target, 'dist'), { recursive: true });
    // Compile from the actual environment entrypoint; never promote a shared bundle.
    const compile = { ...config, main: join(identity.root, 'server', `${pins[channel].entry}.mjs`), no_bundle: false, assets: { ...config.assets, directory: join(target, 'dist') } };
    save(join(target, 'compile.json'), compile);
    run(identity.root, join(identity.root, 'node_modules/.bin/wrangler'), ['deploy', '--dry-run', '--config', join(target, 'compile.json'), '--outdir', join(target, 'worker')]);
    assert.ok(existsSync(join(target, 'worker', `${pins[channel].entry}.js`)), 'COMPILED_ENTRYPOINT_MISSING');
    save(join(target, 'deploy.json'), config);
    // Metadata contains secret binding names, never their values.
    cpSync(identity.metadataPath, join(target, 'baseline-metadata.json'));
    assert.deepEqual(sourceIdentity(identity.root, pins[channel].source, pins), { sha: identity.sha, tree: identity.tree }, 'SOURCE_CHANGED_DURING_BUILD');
  }
  const manifest = { schema: 1, channels: Object.fromEntries(Object.entries(channels).map(([channel, { sha, tree, baselineSource, baselineTree, baselineVersion, baselineConfig, baselineMetadata }]) => [channel, { sha, tree, baselineSource, baselineTree, baselineVersion, baselineConfig, baselineMetadata }])), files: Object.fromEntries(files(output).map(path => [path, hash(readFileSync(join(output, path)))])) };
  save(join(output, 'manifest.json'), manifest);
  return hash(readFileSync(join(output, 'manifest.json')));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'seal') {
    assert.equal(args.length, 4, 'seal PRODUCTION_SOURCE BETA_SOURCE BASELINE_DIRECTORY NEW_OUTPUT_DIRECTORY');
    console.log(sealPair({ production: args[0], beta: args[1], baselines: args[2], output: args[3] }));
  } else if (command === 'verify') {
    verifyPackage(args[0], args[1]); console.log('Paired package verified; no live actions performed.');
  } else if (command === 'preflight') {
    assert.equal(args.length, 4, 'preflight PACKAGE DIGEST PRODUCTION_READ_RECEIPT BETA_READ_RECEIPT');
    verifyPackage(args[0], args[1]);
    for (const [i, channel] of ['production', 'beta'].entries()) checkLiveBaseline(json(args[i + 2]), json(join(args[0], channel, 'baseline-metadata.json')));
    console.log('Baseline versions and metadata match fresh read receipts. Schema, acceptance and upload readback gates remain separate.');
  } else throw Error('COMMAND_REQUIRED: seal | verify | preflight');
}
