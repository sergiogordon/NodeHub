import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');

test('candidate workflow requires an exact source SHA and has no Cloudflare acceptance, deployment or secret access', () => {
  assert.match(workflow, /on:\n {2}workflow_dispatch:\n {4}inputs:/);
  assert.match(workflow, /beta_source_sha:[\s\S]*?required: true[\s\S]*?type: string/);
  assert.match(workflow, /BETA_SOURCE_SHA: \$\{\{ inputs\.beta_source_sha \}\}/);
  assert.match(workflow, /ref: \$\{\{ inputs\.beta_source_sha \}\}[\s\S]*?path: candidate-source[\s\S]*?persist-credentials: false/);
  assert.match(workflow, /cache-dependency-path: candidate-source\/package-lock\.json/);
  assert.match(workflow, /working-directory: candidate-source[\s\S]*?run: npm run verify/);
  assert.match(workflow, /npm audit --omit=dev --audit-level=high/);
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(workflow, /concurrency:\n {2}group: beta-source-validation\n {2}cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /group: deploy-cloudflare/);
  assert.match(workflow, /validate:\n {4}if: \$\{\{\s*github\.ref_type\s*==\s*'branch'\s*&&\s*github\.ref\s*==\s*format\('refs\/heads\/\{0\}',\s*github\.event\.repository\.default_branch\)\s*\}\}/, 'validation is gated on the repository default branch ref');
  assert.doesNotMatch(workflow, /github\.ref_protected/, 'default branch validation does not require branch protection');
  assert.doesNotMatch(workflow, /\bsecrets\b|\$\{\{\s*secrets\.|NODEHUB_BETA_(?:ALLOWED_IPS|ALTERNATE_ORIGINS|EXPECTED_SHA)|CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)|beta-acceptance\.mjs|cloudflare-smoke\.mjs|migrations apply|wrangler deploy|run:\s*.*\bupload\b/i);
  const jobsSection = workflow.match(/^jobs:\n([\s\S]*)$/m)?.[1] ?? '';
  assert.notEqual(jobsSection, '', 'workflow has a jobs section');
  const jobNames = [...jobsSection.matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)].map(([, name]) => name);
  assert.deepEqual(jobNames, ['validate']);
  assert.doesNotMatch(workflow, /^ {2}acceptance:/m, 'candidate workflow has no beta/Cloudflare acceptance job');
});
