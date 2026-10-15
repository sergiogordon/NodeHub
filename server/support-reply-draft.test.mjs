import assert from "node:assert/strict";
import test from "node:test";
import {
  applySupportReplyStyleToResult,
  enrichSupportReplyBrainInput,
  polishSupportReplyDraftText,
  wrapBrainWithSupportReplyStyle,
} from "./support-reply-draft.mjs";
import { supportReplyPolicyPack } from "./support-reply-policy.mjs";

test("support reply policy pack includes shared style guide", () => {
  const pack = supportReplyPolicyPack();
  assert.ok(pack.some(policy => policy.policyId === "ulo-reply-style-guide"));
  assert.ok(pack.some(policy => policy.policyId === "ccv-runtime-skill-1"));
});

test("enrichSupportReplyBrainInput adds structure guidance and 7d metrics", async () => {
  const { input, styleContext } = await enrichSupportReplyBrainInput({
    session: { subjectId: "op-1" },
    target: { licenseId: "lic-1" },
    baseInput: {
      tenantId: "tenant-1",
      threadId: "thread-1",
      licenseId: "lic-1",
      messages: [{ body: "My uptime is 0%", senderUserId: "ulo-1", isMine: false }],
      evidence: { accountState: "messaging_eligible" },
    },
    loadLicenseMetrics: async () => ({
      licenseId: "lic-1",
      readAt: "2026-10-15T00:00:00.000Z",
      uptime7d: 0,
    }),
  });
  assert.equal(styleContext.isFirstReply, true);
  assert.match(input.guidance ?? "", /FIRST operator reply/i);
  assert.match(input.guidance ?? "", /7-day uptime/i);
  assert.equal(input.evidence.uptimeWindow, "7d");
  assert.equal(input.evidence.accountState, "messaging_eligible");
});

test("applySupportReplyStyleToResult polishes draft and records lint", () => {
  const styled = applySupportReplyStyleToResult(
    {
      draft: "Thanks for reaching out — I know that's frustrating. You're at 0% uptime. Happy to help!",
      summary: "fixture",
    },
    { isFirstReply: true, inboundIssueLightweight: false, operatorQuotedPercents: [] },
  );
  assert.ok(!styled.draft.includes("\u2014"));
  assert.equal(styled.supportReplyStyleLint?.ok, true);
});

test("polishSupportReplyDraftText normalizes typography", () => {
  assert.match(polishSupportReplyDraftText("You\u2019re good — thanks!"), /you're/i);
});

test("wrapBrainWithSupportReplyStyle enriches before prepare", async () => {
  let seenGuidance = null;
  const brain = wrapBrainWithSupportReplyStyle(
    {
      async prepare(input) {
        seenGuidance = input.guidance;
        return { draft: "Thanks for reaching out! I know that's tough. Try Wi-Fi. Happy to help!" };
      },
    },
    {
      loadLicenseMetrics: async () => ({
        licenseId: "lic-1",
        readAt: "2026-10-15T00:00:00.000Z",
        uptime7d: 0.35,
      }),
    },
  );
  const result = await brain.prepare(
    {
      licenseId: "lic-1",
      messages: [{ body: "Slow week", isMine: false, senderUserId: "ulo-1" }],
      evidence: {},
    },
    { session: { subjectId: "op-1" } },
  );
  assert.match(seenGuidance ?? "", /35%/);
  assert.equal(result.supportReplyThreadPosition, "first");
});
