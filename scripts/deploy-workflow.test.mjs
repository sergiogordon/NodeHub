import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// This workflow validates a candidate source SHA only. Its safety boundary is
// asserted here so a later edit cannot silently restore push deployment,
// live acceptance, migration, or Cloudflare-credential paths.
const workflow = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const triggerBlock = workflow.split(/^permissions:/m)[0];
const triggers = triggerBlock.match(/^on:\n[\s\S]*$/m)?.[0] ?? "";
const runCommands = [...workflow.matchAll(/^ {6}- run: (.+)$/gm)].map(match => match[1].trim());
const stepHeaders = [...workflow.matchAll(/^ {6}- (.+)$/gm)].map(match => match[1].trim());
const actionRefs = [...workflow.matchAll(/^ {6}- uses: (\S+)$/gm)].map(match => match[1]);
const jobsBlock = workflow.split(/^jobs:\n/m)[1] ?? "";
const jobNames = [...jobsBlock.matchAll(/^ {2}([a-z0-9_-]+):$/gm)].map(match => match[1]);
const permissionsBlockMatch = workflow.match(/^permissions:\n((?: {2}[^\n]+\n)+)/m);
const permissionsBlock = permissionsBlockMatch ? `permissions:\n${permissionsBlockMatch[1]}` : "";

test("the source-validation workflow is manual only", () => {
  assert.equal(triggers, "on:\n  workflow_dispatch:\n    inputs:\n      beta_source_sha:\n        description: Exact 40-character source SHA expected on public beta\n        required: true\n        type: string\n");
  assert.match(workflow, /group: beta-source-validation/);
  assert.match(workflow, /cancel-in-progress: false/);
});

test("the workflow validates and checks out the exact candidate SHA", () => {
  const validationIndex = workflow.indexOf("- name: Validate default workflow ref and exact source SHA inputs");
  const checkoutIndex = workflow.indexOf("- uses: actions/checkout@");
  assert.ok(validationIndex >= 0 && validationIndex < checkoutIndex, "input validation runs before candidate checkout");
  const validationStep = workflow.slice(validationIndex, checkoutIndex).trimEnd();
  assert.equal(validationStep, [
    "- name: Validate default workflow ref and exact source SHA inputs",
    "        env:",
    "          EXPECTED_DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}",
    "          BETA_SOURCE_SHA: ${{ inputs.beta_source_sha }}",
    "        run: |",
    "          [[ \"$GITHUB_REF\" == \"refs/heads/$EXPECTED_DEFAULT_BRANCH\" ]]",
    "          [[ \"$BETA_SOURCE_SHA\" =~ ^[a-f0-9]{40}$ ]]",
  ].join("\n"));
  assert.match(workflow, /BETA_SOURCE_SHA: \$\{\{ inputs\.beta_source_sha \}\}/);
  assert.match(workflow, /\[\[ "\$BETA_SOURCE_SHA" =~ \^\[a-f0-9\]\{40\}\$ \]\]/);
  assert.match(workflow, /ref: \$\{\{ inputs\.beta_source_sha \}\}/);
  assert.equal((workflow.match(/uses: actions\/checkout@/g) ?? []).length, 1);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 1);
});

test("the workflow has read-only repository permissions and pinned actions", () => {
  assert.equal(permissionsBlock, "permissions:\n  contents: read\n");
  assert.equal((workflow.match(/^permissions:/gm) ?? []).length, 1);
  assert.doesNotMatch(workflow, /github\.token/);
  assert.deepEqual(actionRefs, [
    "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  ]);
  assert.deepEqual(jobNames, ["validate"]);
  assert.deepEqual(stepHeaders, [
    "name: Validate default workflow ref and exact source SHA inputs",
    "uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
    "run: npm ci",
    "run: npm run verify",
    "run: npm audit --omit=dev --audit-level=high",
  ]);
});

test("the workflow runs source checks and the production dependency audit", () => {
  assert.deepEqual(runCommands, ["npm ci", "npm run verify", "npm audit --omit=dev --audit-level=high"]);
  assert.match(workflow, /timeout-minutes: 45/);
});

test("the workflow cannot deploy, migrate, accept live beta, or access Cloudflare credentials", () => {
  assert.doesNotMatch(workflow, /npx wrangler deploy|d1 migrations apply|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|secrets\.|cf:accept|cf:beta:accept|cf:smoke/);
  assert.doesNotMatch(workflow, /github\.token/);
});

test("the separate required Verify workflow remains PR and main scoped", () => {
  const verify = readFileSync(new URL("../.github/workflows/verify.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  // #176 narrowed PR types, ignores docs-only paths, and skips draft PRs; push stays main-only.
  assert.match(verify, /^on:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]\n {4}paths-ignore: \['docs\/\*\*', '\*\*\/\*\.md'\]\n {2}push:\n {4}branches: \[main\]/m);
  assert.match(verify, /github\.event\.pull_request\.draft == false/);
  assert.match(verify, /npm run lint/);
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const commands = [...verify.matchAll(/^ +(?:- run: )?(npm run test:[\w:-]+)(?: &)?$/gm)];
  assert.deepEqual(commands.map(match => match[1]), scripts.test.split(" && "));
  for (const suite of ["bff", "libsql"]) {
    assert.ok(verify.includes(`npm run test:${suite} &\n          ${suite}_pid=$!`));
    assert.ok(verify.includes(`wait "$${suite}_pid" || status=1`));
  }
  assert.ok(verify.includes('exit "$status"'));
  assert.match(verify, /fail-fast: false\n +matrix:\n +lane: \[build, database\]/);
  assert.match(verify, /  verify:\n    needs: \[checks, agent-evals\]\n    if: always\(\)/);
  for (const job of ["checks", "agent-evals"]) {
    assert.ok(verify.includes(`needs.${job}.result == 'success'`));
  }
});
