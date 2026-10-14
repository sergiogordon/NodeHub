import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BASELINES = {
  production: { source: '7048cffdab0c1ae08c7b7451e515d0e32ceb0354', version: '17d2d5d8-50c7-4019-a8b3-c40acf94c330', entry: 'owner-manual-production-worker', config: 'e943b675c3fd0d750df857b714ec30406491e60ed17206dd19b1c70b2b4fd414', metadata: '10e7dcf7dde8ba152c34645c7a95247305e2e0482e25b9e37e3eebb4bad1af00' },
  beta: { source: 'e437ddee16a57fd82ccfd39a93556b1f1aef9aa0', version: '854e4d5e-c7e3-4be3-8497-aa5b68fadf0b', entry: 'owner-beta-application-worker', config: '99f648323fe870afc7cb971333b2b57861e4fbb4df109f4b8f9530f476742602', metadata: '163386f13f55b725753142c24074b2b8465832f3dbfa5672a9313dcfe70af51a' },
};
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
function run(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, `${command} ${args[0]} failed; inspect local command output separately`);
  return result.stdout.trim();
}
function files(root, prefix = '') {
  return readdirSync(join(root, prefix)).sort().flatMap(name => {
    const path = join(prefix, name), stat = lstatSync(join(root, path));
    assert.ok(!stat.isSymbolicLink(), 'PACKAGE_SYMLINK_FORBIDDEN');
    return stat.isDirectory() ? files(root, path) : [path];
  });
}
export function sourceIdentity(root, baseline) {
  assert.equal(run(root, 'git', ['status', '--porcelain', '--untracked-files=all']), '', 'SOURCE_NOT_CLEAN');
  run(root, 'git', ['merge-base', '--is-ancestor', baseline, 'HEAD']);
  return { sha: run(root, 'git', ['rev-parse', 'HEAD']), tree: run(root, 'git', ['rev-parse', 'HEAD^{tree}']) };
}
export function frozenConfig(baseline, channel, source) {
  assert.ok(BASELINES[channel], 'INVALID_CHANNEL');
  const config = structuredClone(baseline);
  assert.equal(config.name, channel === 'production' ? 'nodehub' : 'nodehub-staging', 'WORKER_SCOPE_CHANGED');
  assert.ok(config.main.endsWith(`${BASELINES[channel].entry}.js`), 'ENTRYPOINT_CHANGED');
  assert.ok(!config.bindings && !config.secrets, 'SECRET_CONFIGURATION_FORBIDDEN');
  assert.ok(!Object.keys(config.vars ?? {}).some(key => /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ACCOUNT_JSON|STORAGE_KEY/.test(key)), 'SECRET_VARIABLE_FORBIDDEN');
  config.main = `worker/${BASELINES[channel].entry}.js`;
  config.no_bundle = true;
  // Both existing dashboard domains have workers.dev disabled. Make the
  // production omission explicit rather than relying on Wrangler defaults.
  config.workers_dev = false;
  if (channel === 'beta') {
    config.vars = { ...config.vars, NODEHUB_BETA_NETWORK_ACCESS: 'public' };
    delete config.vars.NODEHUB_BETA_ALLOWED_IPS;
  }
  config.assets.directory = 'dist';
  config.vars = { ...config.vars, NODEHUB_RELEASE_SHA: source.sha, NODEHUB_LICENSE_PASS_ISSUING: '0', NODEHUB_LICENSE_PASS_WRITES_FROZEN: '1' };
  // Deployment never applies schema. Remove inherited local-machine migration paths.
  config.d1_databases = config.d1_databases.map(({ migrations_dir: _ignored, ...db }) => db);
  return config;
}
export function verifyPackage(root, expectedDigest) {
  const bytes = readFileSync(join(root, 'manifest.json'));
  assert.equal(hash(bytes), expectedDigest, 'PACKAGE_MANIFEST_CHANGED');
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.schema, 1);
  assert.deepEqual(files(root).filter(p => p !== 'manifest.json').sort(), Object.keys(manifest.files).sort(), 'PACKAGE_FILE_SET_CHANGED');
  for (const [path, digest] of Object.entries(manifest.files)) assert.equal(hash(readFileSync(join(root, path))), digest, `PACKAGE_FILE_CHANGED:${path}`);
  for (const channel of ['production', 'beta']) {
    assert.equal(manifest.channels[channel].baselineSource, BASELINES[channel].source);
    const config = json(join(root, channel, 'deploy.json'));
    assert.equal(config.main, `worker/${BASELINES[channel].entry}.js`);
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_ISSUING, '0');
    assert.equal(config.vars.NODEHUB_LICENSE_PASS_WRITES_FROZEN, '1');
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
export function sealPair({ production, beta, baselines, output }) {
  output = resolve(output);
  assert.ok(!existsSync(output), 'OUTPUT_ALREADY_EXISTS');
  const channels = {};
  // Check both sources and pinned baseline inputs before creating artifacts.
  for (const channel of ['production', 'beta']) {
    const root = resolve(channel === 'production' ? production : beta), baseline = BASELINES[channel];
    const configPath = join(baselines, `${channel}-activation.json`), metadataPath = join(baselines, `post-${channel}-metadata.json`);
    assert.equal(hash(readFileSync(configPath)), baseline.config, 'BASELINE_CONFIG_CHANGED');
    assert.equal(hash(readFileSync(metadataPath)), baseline.metadata, 'BASELINE_METADATA_CHANGED');
    channels[channel] = { ...sourceIdentity(root, baseline.source), baselineSource: baseline.source, baselineVersion: baseline.version, root, configPath, metadataPath };
  }
  for (const channel of ['production', 'beta']) {
    const identity = channels[channel], target = join(output, channel);
    mkdirSync(target, { recursive: true });
    const config = frozenConfig(json(identity.configPath), channel, identity);
    run(identity.root, 'npm', ['run', 'build']);
    cpSync(join(identity.root, 'dist'), join(target, 'dist'), { recursive: true });
    // Compile from the actual environment entrypoint; never promote a shared bundle.
    const compile = { ...config, main: join(identity.root, 'server', `${BASELINES[channel].entry}.mjs`), no_bundle: false, assets: { ...config.assets, directory: join(target, 'dist') } };
    save(join(target, 'compile.json'), compile);
    run(identity.root, join(identity.root, 'node_modules/.bin/wrangler'), ['deploy', '--dry-run', '--config', join(target, 'compile.json'), '--outdir', join(target, 'worker')]);
    assert.ok(existsSync(join(target, 'worker', `${BASELINES[channel].entry}.js`)), 'COMPILED_ENTRYPOINT_MISSING');
    save(join(target, 'deploy.json'), config);
    // Metadata contains secret binding names, never their values.
    cpSync(identity.metadataPath, join(target, 'baseline-metadata.json'));
    assert.deepEqual(sourceIdentity(identity.root, BASELINES[channel].source), { sha: identity.sha, tree: identity.tree }, 'SOURCE_CHANGED_DURING_BUILD');
  }
  const manifest = { schema: 1, channels: Object.fromEntries(Object.entries(channels).map(([channel, { sha, tree, baselineSource, baselineVersion }]) => [channel, { sha, tree, baselineSource, baselineVersion }])), files: Object.fromEntries(files(output).map(path => [path, hash(readFileSync(join(output, path)))])) };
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
