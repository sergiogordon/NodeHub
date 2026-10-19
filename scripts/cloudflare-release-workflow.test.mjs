import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/cloudflare-release.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const acceptanceScript = readFileSync(new URL("./cloudflare-acceptance.mjs", import.meta.url), "utf8");
const triggerBlock = workflow.match(/^on:\n([\s\S]*?)^permissions:/m)?.[1] ?? "";
const actionRefs = [...workflow.matchAll(/^\s+(?:-\s+)?uses: (\S+)$/gm)].map((match) => match[1]);
const deployStart = (target) => workflow.indexOf(`- name: Deploy ${target}`);
const deployEnd = (target) => workflow.indexOf(`\n      - name:`, deployStart(target) + 1);

test("release is triggered only by completion of Verify on main", () => {
  assert.match(triggerBlock, /workflows:\n\s+- Verify/);
  assert.match(triggerBlock, /types:\n\s+- completed/);
  assert.match(triggerBlock, /branches:\n\s+- main/);
  assert.doesNotMatch(triggerBlock, /workflow_dispatch|pull_request|^\s+push:/m);
  assert.equal((workflow.match(/workflow_run\.conclusion == 'success'/g) ?? []).length, 2);
  assert.equal((workflow.match(/workflow_run\.event == 'push'/g) ?? []).length, 2);
  assert.equal((workflow.match(/workflow_run\.head_branch == 'main'/g) ?? []).length, 2);
  assert.equal((workflow.match(/workflow_run\.head_repository\.full_name == github\.repository/g) ?? []).length, 2);
});

test("release serializes and uses read-only repository permissions with pinned actions", () => {
  assert.match(workflow, /group: cloudflare-production-release/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /queue: max/);
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.deepEqual(actionRefs, [
    "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
    "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  ]);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.equal((workflow.match(/ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /upload-artifact|download-artifact/i);
});

test("staging and production recheck the exact SHA before publishing", () => {
  for (const target of ["staging", "production"]) {
    const guard = workflow.indexOf(`- name: Recheck main before ${target} publish`);
    const deploy = deployStart(target);
    assert.ok(guard >= 0 && guard < deploy, `${target} freshness guard precedes publish`);
    assert.match(workflow.slice(guard, deploy), /gh api "repos\/\$REPOSITORY\/commits\/main"/);
    assert.match(workflow.slice(guard, deploy), /SOURCE_SHA.*github\.event\.workflow_run\.head_sha/);
    assert.match(workflow.slice(deploy, deployEnd(target)), /if: steps\.[a-z_]+\.outputs\.current == 'true'/);
  }
});

test("staging signed acceptance gates production and targets only staging", () => {
  const stagingDeploy = deployStart("staging");
  const readiness = workflow.indexOf("- name: Wait for read-only staging health readiness");
  const acceptance = workflow.indexOf("- name: Run signed acceptance against the exact staging origin");
  const productionDeploy = deployStart("production");
  const smoke = workflow.indexOf("- name: Run read-only production smoke checks");
  assert.ok(stagingDeploy < readiness && readiness < acceptance && acceptance < productionDeploy && productionDeploy < smoke);
  assert.match(workflow.slice(readiness, acceptance), /node scripts\/cloudflare-staging-readiness\.mjs/);
  assert.doesNotMatch(workflow.slice(readiness, acceptance), /CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|authorization:/i);
  assert.match(workflow.slice(acceptance, productionDeploy), /ACCEPT_BASE_URL: https:\/\/staging\.unetworknodes\.io/);
  assert.match(workflow.slice(acceptance, productionDeploy), /ACCEPT_STATE_FILE: \$\{\{ runner\.temp \}\}/);
  assert.doesNotMatch(workflow.slice(acceptance, productionDeploy), /ACCEPT_AUTOMATION|ACCEPT_PRIVATE_KEY|ACCEPT_RESUME|ACCEPT_ALT_ORIGIN|ACCEPT_ACCOUNT_SETTINGS_WRITE|ACCEPT_LICENSE_PASS_/);
  assert.match(workflow.slice(acceptance, productionDeploy), /npm run cf:accept/);
  assert.match(acceptanceScript, /const FRESH_WALLET = process\.env\.ACCEPT_PRIVATE_KEY === undefined && !RESUME/);
  assert.match(acceptanceScript, /if \(process\.env\.ACCEPT_AUTOMATION === "1"\)/);
  assert.match(acceptanceScript, /kind: "message_triage"/);
  assert.match(workflow, /needs: staging/);
  assert.match(workflow, /^\x20{4}environment: Production$/m);
  assert.doesNotMatch(workflow, /^\x20{4}environment: production$/m);
  assert.match(workflow.slice(smoke), /SMOKE_BASE_URL: https:\/\/manage\.unetworknodes\.io/);
  assert.match(workflow.slice(smoke), /npm run cf:smoke/);
});

test("Cloudflare credentials are scoped to deploy steps only", () => {
  for (const target of ["staging", "production"]) {
    const start = deployStart(target);
    const end = deployEnd(target);
    const deployStep = workflow.slice(start, end);
    assert.match(deployStep, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
    assert.match(deployStep, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/);
    assert.match(deployStep, /SOURCE_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
    assert.ok(deployStep.includes(`run: npx wrangler deploy --env ${target} --message "$SOURCE_SHA"`));
  }
  const nonDeploySteps = workflow
    .split(/(?=^ {6}- name:|^ {6}- uses:)/m)
    .filter((step) => !/^ {6}- name: Deploy (?:staging|production)/m.test(step));
  assert.doesNotMatch(nonDeploySteps.join("\n"), /CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID/);
});

test("workflow does not apply migrations or change Stripe configuration", () => {
  assert.doesNotMatch(workflow, /d1 migrations apply|stripe|billing|upload-artifact|download-artifact/i);
});
