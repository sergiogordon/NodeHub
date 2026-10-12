import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const PRODUCTION_BASELINE_SHA = '8f20c45ec6c1449cef82982dfa52c4ad4dac4b77';
export const PRODUCTION_SERVICE_BINDINGS = Object.freeze([
  Object.freeze({ binding: 'OWNER_COMMUNITY_CONTEXT', service: 'nodehub-staging', entrypoint: 'OwnerCommunityContext' }),
  Object.freeze({ binding: 'OWNER_MANUAL_BETA_CONTEXT', service: 'nodehub-staging', entrypoint: 'OwnerBetaContext' }),
]);
export const PRODUCTION_D1 = Object.freeze([
  Object.freeze({ binding: 'DB', database_name: 'nodehub-production', database_id: 'a271f28f-f14a-4ad4-996a-5da42b46418f' }),
  Object.freeze({ binding: 'BETA_PROOF_DB', database_name: 'nodehub-staging', database_id: '167f457a-fded-49a3-94ab-2d5b00b95869' }),
]);
const PRODUCTION_QUEUE_PRODUCERS = Object.freeze([
  Object.freeze({ binding: 'AUTOMATION_QUEUE', queue: 'nodehub-automation' }),
]);
const PRODUCTION_QUEUE_CONSUMERS = Object.freeze([
  Object.freeze({ queue: 'nodehub-automation', max_batch_size: 1, max_retries: 8, dead_letter_queue: 'nodehub-automation-failed' }),
]);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const digest = value => createHash('sha256').update(value).digest('hex');

export function assertProductionBaselineAncestry(firstParentCommits, baselineSha = PRODUCTION_BASELINE_SHA) {
  if (!/^[a-f0-9]{40}$/.test(baselineSha ?? '') || typeof firstParentCommits !== 'string'
    || !firstParentCommits.trim().split(/\s+/).includes(baselineSha)) throw new Error('PRODUCTION_BASELINE_REQUIRED');
  return true;
}

export function readProductionConfig(path = join(projectRoot, 'wrangler.jsonc')) {
  const result = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'));
  if (result.error) throw new Error('PRODUCTION_RELEASE_CONFIG_INVALID');
  return result.config;
}

function productionReleaseConfig(config, sha) {
  if (!config?.env?.production) throw new Error('PRODUCTION_RELEASE_CONFIG_INVALID');
  const shape = structuredClone(config.env.production);
  const { env: _environments, ...common } = config;
  const result = { ...common, ...shape, main: 'worker/cloudflare-worker.js', no_bundle: true,
    assets: { ...shape.assets, directory: 'dist' }, vars: { ...shape.vars, NODEHUB_RELEASE_SHA: sha } };
  delete result.$schema;
  return result;
}

function files(root, prefix = '') {
  return readdirSync(join(root, prefix)).sort().flatMap(name => {
    const path = join(prefix, name), stat = lstatSync(join(root, path));
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error('PRODUCTION_RELEASE_SPECIAL_FILE_FORBIDDEN');
    return stat.isDirectory() ? files(root, path) : [path];
  });
}

export function sealProductionRelease(root, sha, baselineSha = PRODUCTION_BASELINE_SHA) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || baselineSha !== PRODUCTION_BASELINE_SHA) throw new Error('PRODUCTION_RELEASE_SOURCE_REQUIRED');
  const paths = files(root).filter(path => path !== 'manifest.json');
  if (!paths.includes('dist/index.html') || !paths.includes('worker/cloudflare-worker.js') || !paths.includes('deployment.json')) throw new Error('PRODUCTION_RELEASE_INCOMPLETE');
  const manifest = { schema: 1, channel: 'production', sha, baselineSha,
    files: Object.fromEntries(paths.map(path => [path, digest(readFileSync(join(root, path)))])) };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return digest(readFileSync(join(root, 'manifest.json')));
}

export function verifyProductionRelease(root, sha, expectedDigest) {
  const bytes = readFileSync(join(root, 'manifest.json'));
  if (!/^[a-f0-9]{64}$/.test(expectedDigest ?? '') || digest(bytes) !== expectedDigest) throw new Error('PRODUCTION_RELEASE_MANIFEST_DIGEST_MISMATCH');
  const manifest = JSON.parse(bytes);
  if (manifest.schema !== 1 || manifest.channel !== 'production' || manifest.sha !== sha || manifest.baselineSha !== PRODUCTION_BASELINE_SHA
    || !/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('PRODUCTION_RELEASE_SHA_MISMATCH');
  const actual = files(root).filter(path => path !== 'manifest.json');
  if (JSON.stringify(actual.sort()) !== JSON.stringify(Object.keys(manifest.files).sort())) throw new Error('PRODUCTION_RELEASE_FILE_SET_MISMATCH');
  for (const path of actual) if (digest(readFileSync(join(root, path))) !== manifest.files[path]) throw new Error('PRODUCTION_RELEASE_CONTENT_MISMATCH');
  return manifest;
}

export function assertProductionEntryPoint(bundlePath) {
  const source = readFileSync(bundlePath, 'utf8');
  const exports = new Set();
  for (const match of source.matchAll(/\bexport\s*\{([^}]*)\}\s*;?/g)) {
    for (const specifier of match[1].split(',')) {
      const name = specifier.trim().split(/\s+as\s+/).at(-1);
      if (/^[A-Za-z_$][\w$]*$/.test(name ?? '')) exports.add(name);
    }
  }
  for (const name of ['OwnerManualDraftApi', 'OwnerBetaOCR', 'OwnerCommunityApi']) {
    if (!exports.has(name)) throw new Error('PRODUCTION_RPC_ENTRYPOINT_EXPORTS_INVALID');
  }
  return exports;
}

export function productionWranglerBuildConfig(config, assetDirectory) {
  if (!config?.env?.production || typeof assetDirectory !== 'string' || !assetDirectory.startsWith('/')) {
    throw new Error('PRODUCTION_RELEASE_CONFIG_INVALID');
  }
  const result = structuredClone(config);
  delete result.$schema;
  result.assets = { ...result.assets, directory: assetDirectory };
  result.d1_databases = (result.d1_databases ?? []).map(({ migrations_dir: _migrationsDir, ...database }) => database);
  result.env.production.assets = { ...result.env.production.assets, directory: assetDirectory };
  result.env.production.d1_databases = result.env.production.d1_databases.map(({ migrations_dir: _migrationsDir, ...database }) => database);
  return result;
}

function sameJSON(actual, expected) { return JSON.stringify(actual) === JSON.stringify(expected); }

export function assertProductionDeploymentTopology(config, sha) {
  if (config.name !== 'nodehub' || config.workers_dev !== true || config.preview_urls !== true
    || !sameJSON(config.routes, [{ pattern: 'manage.unetworknodes.io', custom_domain: true }])
    || !sameJSON(config.services, PRODUCTION_SERVICE_BINDINGS)
    || !sameJSON(config.d1_databases, PRODUCTION_D1)
    || !sameJSON(config.triggers?.crons, ['*/15 * * * *'])
    || !sameJSON(config.queues?.producers, PRODUCTION_QUEUE_PRODUCERS)
    || !sameJSON(config.queues?.consumers, PRODUCTION_QUEUE_CONSUMERS)
    || config.assets?.run_worker_first !== true || config.assets?.not_found_handling !== 'none'
    || config.vars?.UNETWORK_ALLOWED_ORIGINS !== 'https://manage.unetworknodes.io'
    || config.vars?.OWNER_MANUAL_BETA_ENABLED !== '1' || config.vars?.OWNER_BETA_OCR_ENABLED !== '1'
    || config.vars?.OWNER_COMMUNITY_GENERATION !== '1' || config.vars?.OWNER_BETA_CONTEXT_72H_ENABLED !== '1'
    || config.vars?.NODEHUB_COMMUNITY_BACKGROUND !== '0' || config.vars?.NODEHUB_COMMUNITY_DELIVERY !== '0'
    || config.vars?.NODEHUB_COMMUNITY_EXECUTOR_APPROVED !== '0'
    || config.vars?.NODEHUB_LICENSE_PASS_WRITES_FROZEN !== '1'
    || config.vars?.NODEHUB_LICENSE_PASS_ISSUING !== undefined && config.vars.NODEHUB_LICENSE_PASS_ISSUING !== '0'
    || config.vars?.NODEHUB_RELEASE_SHA !== sha || Object.hasOwn(config.vars ?? {}, 'NODEHUB_STORAGE_KEY')
    || config.no_bundle !== true || config.assets?.directory !== 'dist' || config.main !== 'worker/cloudflare-worker.js') {
    throw new Error('PRODUCTION_OWNER_TOPOLOGY_INVALID');
  }
  return true;
}

function currentSource(sha) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' });
  if (head.error || head.status !== 0 || head.stdout.trim() !== sha) throw new Error('PRODUCTION_SOURCE_SHA_MISMATCH');
  // Later review fixes may be added as commits, so the baseline need not be
  // HEAD's immediate parent. A shallow checkout is acceptable only when it
  // still includes the pinned baseline and its first-parent path.
  const ancestry = spawnSync('git', ['rev-list', '--first-parent', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' });
  if (ancestry.error || ancestry.status !== 0) throw new Error('PRODUCTION_BASELINE_REQUIRED');
  assertProductionBaselineAncestry(ancestry.stdout);
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: projectRoot, encoding: 'utf8' });
  if (status.error || status.status !== 0 || status.stdout.trim()) throw new Error('PRODUCTION_SOURCE_TREE_DIRTY');
}

export function sealOwnerBetaProductionArtifact({ root, sha } = {}) {
  currentSource(sha);
  const buildRoot = mkdtempSync(join(tmpdir(), 'owner-beta-production-build-'));
  try {
    const assets = join(buildRoot, 'assets'), outdir = join(buildRoot, 'bundle');
    const configDir = join(buildRoot, 'wrangler-config'), configPath = join(buildRoot, 'wrangler.json');
    const frontendBuild = spawnSync('npm', ['run', 'build', '--', '--outDir', assets], {
      cwd: projectRoot,
      encoding: 'utf8',
    });
    if (frontendBuild.error || frontendBuild.status !== 0) throw new Error('PRODUCTION_FRONTEND_BUILD_FAILED');
    const wranglerConfig = productionWranglerBuildConfig(readProductionConfig(join(projectRoot, 'wrangler.jsonc')), assets);
    writeFileSync(configPath, JSON.stringify(wranglerConfig, null, 2) + '\n');
    const result = spawnSync(resolve(projectRoot, 'node_modules/.bin/wrangler'), [
      'deploy', 'server/owner-manual-production-worker.mjs', '--dry-run', '--outdir', outdir,
      '--config', configPath, '--env', 'production',
    ], {
      cwd: projectRoot,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', XDG_CONFIG_HOME: configDir },
      encoding: 'utf8',
    });
    if (result.error || result.status !== 0) throw new Error('PRODUCTION_LOCAL_WRANGLER_BUILD_FAILED');
    const appBundle = join(outdir, 'owner-manual-production-worker.js');
    assertProductionEntryPoint(appBundle);
    mkdirSync(join(root, 'worker'), { recursive: true });
    copyFileSync(appBundle, join(root, 'worker/cloudflare-worker.js'));
    rmSync(join(root, 'dist'), { recursive: true, force: true });
    cpSync(assets, join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'deployment.json'), JSON.stringify(readProductionConfig(join(projectRoot, 'wrangler.jsonc')), null, 2) + '\n');
    return sealProductionRelease(root, sha);
  } finally { rmSync(buildRoot, { recursive: true, force: true }); }
}

export function ownerBetaProductionArtifactConfigs({ root, sha, digest: expectedDigest } = {}) {
  verifyProductionRelease(root, sha, expectedDigest);
  assertProductionEntryPoint(join(root, 'worker/cloudflare-worker.js'));
  const source = readProductionConfig(join(root, 'deployment.json'));
  const app = productionReleaseConfig(source, sha);
  app.main = resolve(root, 'worker/cloudflare-worker.js');
  app.assets.directory = resolve(root, 'dist');
  app.d1_databases = app.d1_databases.map(({ migrations_dir: _migrationsDir, ...database }) => database);
  const serialized = { ...app, main: 'worker/cloudflare-worker.js', assets: { ...app.assets, directory: 'dist' } };
  assertProductionDeploymentTopology(serialized, sha);
  return { app };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, root, sha, ...args] = process.argv.slice(2);
  if (command === 'seal') {
    if (args.length) throw new Error('PRODUCTION_RELEASE_ARGUMENTS_INVALID');
    console.log(sealOwnerBetaProductionArtifact({ root, sha }));
  } else if (command === 'configs') {
    const [manifestDigest] = args;
    const { app } = ownerBetaProductionArtifactConfigs({ root, sha, digest: manifestDigest });
    writeFileSync(join(root, '..', 'owner-beta-production-app-release.json'), JSON.stringify(app, null, 2) + '\n');
  } else throw new Error('PRODUCTION_ARTIFACT_COMMAND_INVALID');
}
