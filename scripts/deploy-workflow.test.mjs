import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// These assertions protect deployment authorization and credential scope;
// artifact content/digest and human approval behavior have separate executable
// negative tests in release-artifact.test.mjs and beta-acceptance.test.mjs.
const workflow = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const jobs = Object.fromEntries([...workflow.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|$(?![\s\S]))/gm)].filter(match => ["prepare", "beta", "beta-denial", "production"].includes(match[1])).map(match => [match[1], match[2]]));
const steps = job => jobs[job].split(/\n(?= {6}- )/);
const step = (job, command) => steps(job).find(part => part.includes(command));

test("release publishing remains main-only, serialized and opt-in", () => {
  assert.match(workflow, /on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:/);
  assert.match(workflow, /group: deploy-cloudflare\n {2}cancel-in-progress: false/);
  assert.match(jobs.prepare, /github.ref == 'refs\/heads\/main' && vars.NODEHUB_BETA_DEPLOY_ENABLED == 'true'/);
  assert.match(jobs.production, /vars.NODEHUB_PRODUCTION_PROMOTION_ENABLED == 'true'/);
});

test("actions are immutable, checkout has no persisted credentials and approval token is read-only", () => {
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  for (const use of workflow.matchAll(/uses: (actions\/[a-z-]+@\S+)/g)) assert.match(use[1], /@[0-9a-f]{40}$/);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, (workflow.match(/uses: actions\/checkout@/g) ?? []).length);
  assert.match(jobs.production, /permissions:\n {6}contents: read\n {6}actions: read/);
  assert.equal((workflow.match(/GITHUB_TOKEN:/g) ?? []).length, 1);
  const approval = step("production", "run: node scripts/beta-promotion-gate.mjs");
  assert.match(approval, /GITHUB_TOKEN: \$\{\{ github.token \}\}/);
  assert.doesNotMatch(approval, /CLOUDFLARE_|secrets\./);
});

test("one verified bundle is sealed before either deployment, and never rebuilt at promotion", () => {
  const before = jobs.prepare;
  assert.match(before, /npm run verify && npm run test:beta/);
  assert.match(before, /npm audit --omit=dev --audit-level=high/);
  assert.ok(before.indexOf("npm run verify") < before.indexOf("--dry-run"));
  assert.ok(before.indexOf("--dry-run") < before.indexOf("release-artifact.mjs seal"));
  assert.doesNotMatch(before, /secrets\./);
  for (const job of ["beta", "production"]) {
    assert.match(jobs[job], /release-artifact.mjs config .release/);
    assert.match(jobs[job], /release-upload.mjs/);
    assert.match(jobs[job], /wrangler versions deploy/);
    assert.doesNotMatch(jobs[job], /wrangler deploy/);
    assert.doesNotMatch(jobs[job], /npm run build|wrangler deploy --env/);
  }
});

test("job retries download the prepared immutable artifact name and digest", () => {
  assert.match(jobs.prepare, /artifact_name: \$\{\{ steps.seal.outputs.artifact_name \}\}/);
  for (const job of ["beta", "production"]) {
    assert.match(jobs[job], /name: \$\{\{ needs.prepare.outputs.artifact_name \}\}/);
    assert.match(jobs[job], /RELEASE_DIGEST: \$\{\{ needs.prepare.outputs.digest \}\}/);
    assert.doesNotMatch(jobs[job], /github.run_attempt/);
  }
});

test("production requires beta signed acceptance, outside-IP denial and recorded human acceptance", () => {
  assert.match(jobs.production, /needs: \[prepare, beta, beta-denial\]/);
  assert.match(jobs.production, /environment:\n {6}name: production/);
  assert.ok(jobs.production.indexOf("beta-promotion-gate.mjs") < jobs.production.indexOf("release-upload.mjs"));
  assert.match(jobs.beta, /runs-on: \[self-hosted, nodehub-beta\]/);
  assert.equal((jobs.beta.match(/run: npm run cf:accept/g) ?? []).length, 2);
  assert.equal((jobs.beta.match(/ACCEPT_BASE_URL: https:\/\/beta.unetworknodes.io/g) ?? []).length, 2);
  assert.match(jobs.beta, /ACCEPT_RESUME: '1'/);
  assert.match(jobs.beta, /npm run cf:beta:accept/);
  assert.doesNotMatch(jobs.beta, /ACCEPT_AUTOMATION:|ACCEPT_ACCOUNT_SETTINGS_WRITE:|ACCEPT_PRIVATE_KEY:/);
  assert.match(jobs["beta-denial"], /run: node scripts\/beta-acceptance.mjs denial/);
  assert.doesNotMatch(jobs.production, /run: npm run cf:accept/);
});

test("Cloudflare secrets are separately scoped to beta and production upload steps", () => {
  const betaUpload = step("beta", "run: node scripts/release-upload.mjs");
  assert.match(betaUpload, /NODEHUB_BETA_WORKER_NAME: \$\{\{ vars.NODEHUB_BETA_WORKER_NAME \}\}/);
  assert.match(betaUpload, /NODEHUB_BETA_QUEUE_NAME: \$\{\{ vars.NODEHUB_BETA_QUEUE_NAME \}\}/);
  assert.match(betaUpload, /NODEHUB_BETA_ALLOWED_IPS: \$\{\{ vars.NODEHUB_BETA_ALLOWED_IPS \}\}/);
  assert.match(betaUpload, /NODEHUB_BETA_D1_ID: \$\{\{ vars.NODEHUB_BETA_D1_ID \}\}/);
  assert.match(betaUpload, /NODEHUB_BETA_D1_NAME: \$\{\{ vars.NODEHUB_BETA_D1_NAME \}\}/);
  const acceptance = step("beta", "run: npm run cf:beta:accept");
  assert.match(acceptance, /NODEHUB_WORKERS_SUBDOMAIN: \$\{\{ vars.NODEHUB_WORKERS_SUBDOMAIN \}\}/);
  assert.match(acceptance, /NODEHUB_BETA_LEGACY_VERSION_ID: \$\{\{ vars.NODEHUB_BETA_LEGACY_VERSION_ID \}\}/);
  assert.match(acceptance, /NODEHUB_BETA_CURRENT_VERSION_ID: \$\{\{ steps.beta-upload.outputs.version_id \}\}/);
  for (const [job, secret] of [["beta", "CLOUDFLARE_BETA_API_TOKEN"], ["production", "CLOUDFLARE_PRODUCTION_API_TOKEN"]]) {
    assert.equal((jobs[job].match(/CLOUDFLARE_API_TOKEN:/g) ?? []).length, 2);
    const deploy = step(job, "run: node scripts/release-upload.mjs");
    assert.match(deploy, new RegExp(`CLOUDFLARE_API_TOKEN: \\$\\{\\{ secrets\\.${secret} \\}\\}`));
    assert.match(deploy, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets.CLOUDFLARE_ACCOUNT_ID \}\}/);
  }
  assert.doesNotMatch(jobs["beta-denial"], /secrets\./);
});

test("the production origin is smoked read-only after promotion", () => {
  assert.ok(jobs.production.indexOf("release-upload.mjs") < jobs.production.indexOf("npm run cf:smoke"));
  const smoke = step("production", "run: npm run cf:smoke");
  assert.match(smoke, /SMOKE_BASE_URL: https:\/\/manage.unetworknodes.io/);
  assert.deepEqual([...smoke.matchAll(/^ {8}run:(.*)$/gm)].map(match => match[1].trim()), ["npm run cf:smoke"]);
  assert.doesNotMatch(smoke, /CLOUDFLARE_|secrets\./);
});

test("the workflow never deploys retired staging or applies a remote migration", () => {
  assert.doesNotMatch(workflow, /--env staging|release-staging.json|d1 migrations apply/);
  assert.match(workflow, /D1 migrations.*separately reviewed/);
});
