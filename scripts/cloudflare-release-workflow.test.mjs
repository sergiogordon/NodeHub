import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/cloudflare-release.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const triggerBlock = workflow.match(/^on:\n([\s\S]*?)^permissions:/m)?.[1] ?? "";

test("publisher readiness runs only after a successful same-repository Verify push to main", () => {
  assert.match(triggerBlock, /workflows:\n\s+- Verify/);
  assert.match(triggerBlock, /types:\n\s+- completed/);
  assert.match(triggerBlock, /branches:\n\s+- main/);
  assert.doesNotMatch(triggerBlock, /workflow_dispatch|pull_request|^\s+push:/m);
  assert.match(workflow, /workflow_run\.conclusion == 'success'/);
  assert.match(workflow, /workflow_run\.event == 'push'/);
  assert.match(workflow, /workflow_run\.head_branch == 'main'/);
  assert.match(workflow, /workflow_run\.head_repository\.full_name == github\.repository/);
});

test("readiness is read-only and never deploys, runs acceptance, or touches staging", () => {
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.match(workflow, /group: cloudflare-production-readiness/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /queue: max/);
  assert.doesNotMatch(workflow, /wrangler deploy|d1 migrations apply|cf:accept|cloudflare-acceptance|staging\.unetworknodes\.io|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|secrets\./i);
  assert.match(workflow, /gh api "repos\/\$REPOSITORY\/commits\/main"/);
  assert.match(workflow, /SOURCE_SHA.*github\.event\.workflow_run\.head_sha/);
  assert.match(workflow, /steps\.main_tip\.outputs\.current == 'true'/);
});

test("readiness identifies only the approved Workers Builds trigger and GET-only smoke target", () => {
  assert.match(workflow, /NodeHub production \(manual\)/);
  assert.match(workflow, /41eac24b-8389-43f0-b5b8-f5b4adf93210/);
  assert.match(workflow, /https:\/\/manage\.unetworknodes\.io/);
  assert.match(workflow, /GET-only production smoke check/);
});
