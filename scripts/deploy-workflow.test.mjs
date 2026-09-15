import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The deploy workflow holds a Cloudflare token that can publish to production,
// so its security shape is asserted here rather than left to review. These are
// the properties a later edit is most likely to drop silently.
const workflow = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
const [stagingSection, productionSection] = workflow.split(/\n {2}production:\n/);
const deployCommands = [...workflow.matchAll(/npx wrangler deploy --env (\w+)/g)].map(match => match[1]);

test("the deploy workflow publishes only from main, and can be re-run by hand", () => {
  assert.match(workflow, /on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:/);
  assert.match(workflow, /group: deploy-cloudflare/);
  // A cancelled upload can leave the previous version serving a revision nobody chose.
  assert.match(workflow, /cancel-in-progress: false/);
});

test("the deploy workflow keeps the token's blast radius narrow", () => {
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  // An unpinned tag on a job that holds a production credential is a supply-chain
  // hole: a retagged action would run with that credential.
  assert.doesNotMatch(workflow, /uses: actions\/[a-z-]+@v\d/);
  for (const use of workflow.matchAll(/uses: (actions\/[a-z-]+@\S+)/g)) {
    const [, ref] = use;
    assert.match(ref, /@[0-9a-f]{40}$/, `${ref} must be pinned to a full commit SHA`);
  }
  // Never leave a token in .git/config for the code under test to read.
  const checkouts = (workflow.match(/uses: actions\/checkout@/g) ?? []).length;
  assert.ok(checkouts >= 2, "both jobs check out the repository");
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, checkouts);
  assert.doesNotMatch(workflow, /github\.token/);
});

test("the deployed artifact is the verified artifact", () => {
  assert.match(stagingSection, /- run: npm run verify/);
  // .github/workflows/verify.yml also runs this audit, and `npm run verify`
  // does not, so without it the deploy gate is weaker than the pull-request gate.
  assert.match(stagingSection, /- run: npm audit --omit=dev --audit-level=high/);
  const verifyIndex = stagingSection.indexOf("npm run verify");
  const deployIndex = stagingSection.indexOf("npx wrangler deploy --env staging");
  assert.ok(verifyIndex !== -1 && verifyIndex < deployIndex, "the gate runs before the first upload");
});

test("production is gated on staging answering a real signature", () => {
  assert.deepEqual(deployCommands, ["staging", "production"], "staging is deployed before production");
  assert.match(stagingSection, /ACCEPT_BASE_URL: https:\/\/staging\.unetworknodes\.io/);
  assert.match(stagingSection, /run: npm run cf:accept/);
  assert.match(productionSection, /needs: staging/);
  // Publishing on a push to main is the requirement, so this environment must
  // not carry required reviewers; it exists for the deployment record.
  assert.match(productionSection, /environment: production/);
});

test("a schema change is never applied by the workflow", () => {
  // The command is named in a comment so a migration author knows the step
  // exists; what must never appear is a step that actually runs it.
  const executable = workflow.split("\n").filter(line => /^\s*(-\s*)?run:/.test(line));
  assert.equal(executable.filter(line => /d1 migrations apply/.test(line)).length, 0);
  assert.match(workflow, /#\s+npx wrangler d1 migrations apply/, "the manual step stays documented in place");
});

test("credentials come from secrets and are scoped to the deploy steps", () => {
  assert.equal((workflow.match(/\$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/g) ?? []).length, 2);
  assert.equal((workflow.match(/\$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/g) ?? []).length, 2);
  for (const line of workflow.split("\n")) {
    if (!/CLOUDFLARE_API_TOKEN/.test(line)) continue;
    assert.match(line.trim(), /^CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}$/);
  }
});
