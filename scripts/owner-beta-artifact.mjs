import { mkdirSync, copyFileSync, cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sealRelease, verifyRelease, readConfig, releaseConfig } from './release-artifact.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function sealOwnerBetaArtifact(options) {
  const { root, sha } = options ?? {};
  if (Object.hasOwn(options ?? {}, 'appBundle')) throw Error('BETA_BUNDLE_OVERRIDE_FORBIDDEN');
  const buildRoot = mkdtempSync(join(tmpdir(), 'owner-beta-local-build-'));
  try {
    const outdir = join(buildRoot, 'bundle');
    const configDir = join(buildRoot, 'wrangler-config');
    const result = spawnSync(resolve(projectRoot, 'node_modules/.bin/wrangler'), [
      'deploy', '--dry-run', '--outdir', outdir, '--config', 'wrangler.jsonc', '--env', 'beta',
    ], {
      cwd: projectRoot,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', XDG_CONFIG_HOME: configDir },
      encoding: 'utf8',
    });
    if (result.error || result.status !== 0) throw Error('BETA_LOCAL_WRANGLER_BUILD_FAILED');
    const appBundle = join(outdir, 'owner-beta-application-worker.js');
    assertOwnerBetaArtifactBundle(appBundle);
    mkdirSync(join(root, 'worker'), { recursive: true });
    copyFileSync(appBundle, join(root, 'worker/cloudflare-worker.js'));
    cpSync(join(projectRoot, 'dist'), join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'deployment.json'), JSON.stringify(readConfig(join(projectRoot, 'wrangler.jsonc')), null, 2) + '\n');
    return sealRelease(root, sha);
  } finally {
    rmSync(buildRoot, { recursive: true, force: true });
  }
}

export function assertOwnerBetaArtifactBundle(bundlePath) {
  const source = readFileSync(bundlePath, 'utf8');
  const exports = new Set();
  for (const match of source.matchAll(/\bexport\s*\{([^}]*)\}\s*;?/g)) {
    for (const specifier of match[1].split(',')) {
      const name = specifier.trim().split(/\s+as\s+/).at(-1);
      if (/^[A-Za-z_$][\w$]*$/.test(name ?? '')) exports.add(name);
    }
  }
  if (!exports.has('OwnerBetaContext') || !exports.has('OwnerCommunityContext')) {
    throw Error('BETA_ENTRYPOINT_EXPORTS_INVALID');
  }
  return exports;
}

export function ownerBetaArtifactConfigs({ root, sha, digest, networkAccess = 'public', activateCron = false }) {
  verifyRelease(root, sha, digest);
  assertOwnerBetaArtifactBundle(join(root, 'worker/cloudflare-worker.js'));
  if (typeof activateCron !== 'boolean' || activateCron) throw Error('OWNER_BETA_CRON_ARBITRATION_REQUIRED');
  if (networkAccess !== 'public') throw Error('BETA_NETWORK_ACCESS_INVALID');
  const app = releaseConfig(JSON.parse(readFileSync(join(root, 'deployment.json'))), 'beta', sha, {
    NODEHUB_BETA_WORKER_NAME: 'nodehub-staging',
    NODEHUB_BETA_QUEUE_NAME: 'nodehub-staging-automation',
    NODEHUB_BETA_D1_ID: '167f457a-fded-49a3-94ab-2d5b00b95869',
    NODEHUB_BETA_D1_NAME: 'nodehub-staging',
    NODEHUB_BETA_NETWORK_ACCESS: networkAccess,
  });
  app.main = resolve(root, 'worker/cloudflare-worker.js');
  app.assets.directory = resolve(root, 'dist');
  app.d1_databases = app.d1_databases.map(({ migrations_dir: _migrationsDir, ...database }) => database);
  app.vars.OWNER_BETA_SOURCE_SHA = sha;
  app.vars.OWNER_BETA_MANIFEST_SHA256 = digest;
  return { app };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, root, sha, ...args] = process.argv.slice(2);
  if (command === 'seal') {
    if (args.length) throw Error('BETA_BUNDLE_OVERRIDE_FORBIDDEN');
    console.log(sealOwnerBetaArtifact({ root, sha }));
  }
  else if (command === 'configs') {
    const [digest] = args;
    const { app } = ownerBetaArtifactConfigs({ root, sha, digest });
    writeFileSync(join(root, '..', 'owner-beta-app-release.json'), JSON.stringify(app, null, 2) + '\n');
  } else throw Error('OWNER_BETA_ARTIFACT_COMMAND_INVALID');
}
