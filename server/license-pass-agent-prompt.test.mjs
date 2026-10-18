import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildLicensePassAgentPrompt, buildLicensePassPublicDoc } from "../src/lib/license-pass-agent-prompt.ts";

const token = "synthetic-dispenser-token";
const origin = "https://nodes.example";
const prompt = buildLicensePassAgentPrompt({
  apiOrigin: origin,
  token,
  hostedUrl: `${origin}/api/public/license-pass/hosted/${token}`,
  embedSnippet: `<div data-nodehub-license-pass data-token="${token}" data-theme="dark"></div>\n<script src="${origin}/widget.js" async></script>`,
  docsUrl: `${origin}/docs/license-pass.md`,
});

test("the agent prompt binds the site but always keeps the real dispenser token out", () => {
  const doc = buildLicensePassPublicDoc();
  assert.equal(readFileSync(new URL("../public/docs/license-pass.md", import.meta.url), "utf8"), doc);
  assert.match(prompt, /Copy for your AI agent|Add this operator's NodeHub License Pass/);
  assert.match(prompt, new RegExp(`NODEHUB_API_URL=${origin}`));
  assert.match(prompt, /NODEHUB_LICENSE_PASS_TOKEN=\$NODEHUB_LICENSE_PASS_TOKEN/);
  assert.match(prompt, /do not paste the real token into this AI chat/i);
  assert.match(prompt, /POST https:\/\/nodes\.example\/api\/public\/license-pass\/request/);
  assert.match(prompt, /"email": "<visitor email>"/);
  assert.match(prompt, /leaseCode/);
  assert.match(prompt, /unoSharePercentage/);
  assert.match(prompt, /LICENSE_PASS_WIDGET_CLOSED/);
  assert.match(prompt, /LICENSE_PASS_EMAIL_INVALID/);
  assert.match(prompt, /Go live/);
  assert.match(prompt, /widget\.js/);
  assert.match(prompt, /asks the visitor for an email/);
  assert.match(prompt, /visible in the page source/);
  assert.match(prompt, /Prefer option 1/);
  assert.doesNotMatch(prompt, /stock embed receives `LICENSE_PASS_EMAIL_INVALID`/);
  assert.match(prompt, /\/api\/public\/license-pass\/hosted\/\$NODEHUB_LICENSE_PASS_TOKEN/);
  assert.match(prompt, /\/docs\/license-pass\.md/);
  assert.doesNotMatch(prompt, /CCV|Crown Capital/);
  assert.doesNotMatch(prompt, new RegExp(token));
  assert.doesNotMatch(doc, new RegExp(token));
  assert.match(doc, /NODEHUB_LICENSE_PASS_TOKEN=\$NODEHUB_LICENSE_PASS_TOKEN/);
  assert.match(doc, /\/api\/public\/license-pass\/request/);
  assert.match(doc, /\/api\/public\/license-pass\/replay/);
  assert.doesNotMatch(doc, /CCV|Crown Capital/);
  assert.doesNotMatch(readFileSync(new URL("../public/llms.txt", import.meta.url), "utf8"), /synthetic-dispenser-token/);
});
