import { mkdirSync, copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sealRelease, verifyRelease, readConfig, releaseConfig } from './release-artifact.mjs';

export function sealOwnerBetaArtifact({ root, sha, appBundle }) {
  mkdirSync(join(root, 'worker'), { recursive: true });
  copyFileSync(appBundle, join(root, 'worker/cloudflare-worker.js'));
  cpSync('dist', join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'deployment.json'), JSON.stringify(readConfig(), null, 2) + '\n');
  return sealRelease(root, sha);
}

export function ownerBetaArtifactConfigs({ root, sha, digest, networkAccess = 'exact-ip', allowedIps, activateCron = false }) {
  verifyRelease(root, sha, digest);
  if (typeof activateCron !== 'boolean' || activateCron) throw Error('OWNER_BETA_CRON_ARBITRATION_REQUIRED');
  if (networkAccess !== 'exact-ip') throw Error('BETA_NETWORK_ACCESS_INVALID');
  if (!Array.isArray(allowedIps) || !allowedIps.length || allowedIps.length > 4) throw Error('BETA_EXACT_IPS_REQUIRED');
  const app = releaseConfig(JSON.parse(readFileSync(join(root, 'deployment.json'))), 'beta', sha, {
    NODEHUB_BETA_WORKER_NAME: 'nodehub-staging',
    NODEHUB_BETA_QUEUE_NAME: 'nodehub-staging-automation',
    NODEHUB_BETA_D1_ID: '167f457a-fded-49a3-94ab-2d5b00b95869',
    NODEHUB_BETA_D1_NAME: 'nodehub-staging',
    NODEHUB_BETA_ALLOWED_IPS: JSON.stringify(allowedIps),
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
  if (command === 'seal') console.log(sealOwnerBetaArtifact({ root, sha, appBundle: args[0] }));
  else if (command === 'configs') {
    const [digest, ips] = args;
    const { app } = ownerBetaArtifactConfigs({ root, sha, digest, allowedIps: JSON.parse(ips) });
    writeFileSync(join(root, '..', 'owner-beta-app-release.json'), JSON.stringify(app, null, 2) + '\n');
  } else throw Error('OWNER_BETA_ARTIFACT_COMMAND_INVALID');
}
