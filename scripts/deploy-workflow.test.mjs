import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
test('paired release workflow cannot overwrite distinct live graphs automatically', () => {
  assert.match(workflow, /on:\n {2}workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\bpush:|wrangler|secrets\.|cf:accept|migrations apply/);
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /npm run verify/);
  assert.match(workflow, /npm audit --omit=dev --audit-level=high/);
  for (const ref of workflow.matchAll(/uses: (\S+)/g)) assert.match(ref[1], /@[a-f0-9]{40}$/);
  assert.match(workflow, /docs\/license-pass-paired-release.md/);
});
