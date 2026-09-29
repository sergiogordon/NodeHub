import assert from "node:assert/strict";
import { createInMemorySupportBrainStore, createSupportBrain } from "../server/support-brain.mjs";
import { createSupportRuns } from "../server/support-runs.mjs";
import { createSyntheticSupportProvider } from "../server/support-providers/synthetic.mjs";
import { createUnavailableSupportProvider } from "../server/support-providers/openai-responses.mjs";
import { CCV_SUPPORT_POLICIES } from "../server/support-knowledge.mjs";
import { createSupportDecisionLayer } from "../server/typesafe-jev.mjs";

const session = { tenantId: "ccv-synthetic", subjectId: "uno-synthetic" };
const licenseId = "license-synthetic-1";

function makeCase(name, bodies, { historical = false, copyOnly = false, provider = createSyntheticSupportProvider(), judge = createSupportDecisionLayer() } = {}) {
  const store = createInMemorySupportBrainStore();
  const brain = createSupportBrain({ store, draftProvider: provider, decisionLayer: judge, policyPack: CCV_SUPPORT_POLICIES, exampleRetrievalEnabled: false });
  const conversationId = `thread-${name}`;
  const messages = bodies.map((entry, index) => ({
    id: `msg-${name}-${index + 1}`, body: entry.body, senderUserId: entry.from === "uno" ? session.subjectId : "ulo-synthetic",
    sentAt: new Date(Date.UTC(2026, 8, 29, 12, index)).toISOString(),
  }));
  const target = {
    licenseId, leaseId: `lease-${name}`, conversationId,
    eligibility: { isEligible: !historical, reason: historical ? "HISTORICAL_CONVERSATION" : "OK", uloUserId: "ulo-synthetic" },
    supportEvidence: {},
  };
  const record = { conversation: { id: conversationId, licenseId, leaseId: target.leaseId, unoUserId: session.subjectId, uloUserId: "ulo-synthetic" }, messages };
  const service = createSupportRuns({ store, brain, loadTarget: async () => target, loadConversation: async () => record, manualSendEnabled: !copyOnly });
  return { service, store, input: { session, licenseId, conversationId, idempotencyKey: `scenario-${name}`, expectedLatestMessageId: messages.at(-1)?.id } };
}

const cases = [
  { name: "greeting", messages: [{ from: "ulo", body: "Hi" }], expect: /Hi!/ },
  { name: "followup", messages: [{ from: "ulo", body: "The app still fails." }, { from: "uno", body: "Please check the app status and restart." }, { from: "ulo", body: "Still not working after that step." }], expect: /following up/i },
  { name: "low-rewards", messages: [{ from: "ulo", body: "Why are my rewards so low?" }], expect: /\$5 early adopter match/ },
  { name: "withdrawal", messages: [{ from: "ulo", body: "My withdrawal is pending. What should I do?" }], expect: /support@unetwork\.io/ },
  { name: "historical", messages: [{ from: "ulo", body: "Why is my old license offline?" }], options: { historical: true }, expect: /offline/i },
  { name: "unavailable-judge", messages: [{ from: "ulo", body: "Why is the node offline?" }], expect: /offline/i },
  { name: "copy-only", messages: [{ from: "ulo", body: "Why is the node offline?" }], options: { copyOnly: true }, expect: /offline/i },
  { name: "missing-model", messages: [{ from: "ulo", body: "Why are rewards low?" }], options: { provider: createUnavailableSupportProvider() }, unavailable: "MODEL_CREDENTIALS_MISSING" },
];

const rows = [];
for (const item of cases) {
  const { service, store, input } = makeCase(item.name, item.messages, item.options);
  const run = await service.create(input);
  const repeat = await service.create(input);
  assert.equal(repeat.runId, run.runId, `${item.name}: idempotency`);
  if (item.unavailable) {
    assert.equal(run.availability, "unavailable");
    assert.equal(run.reason, item.unavailable);
  } else {
    assert.equal(run.availability, "generated", `${item.name}: draft`);
    assert.match(run.customerDraft, item.expect);
    assert.ok(run.reviewReasons.includes("operator_review"));
  }
  if (item.name === "withdrawal") {
    assert.match(run.customerDraft, /registered Unetwork address/);
    assert.match(run.customerDraft, new RegExp(licenseId));
    assert.doesNotMatch(run.customerDraft, /send (?:me|us) (?:your )?(?:license ID|email address)/i);
  }
  if (item.name === "low-rewards") assert.doesNotMatch(run.customerDraft, /you earned|your payout is/i);
  if (item.name === "historical") assert.equal(run.deliveryPermission, "prohibited");
  if (item.name === "copy-only") assert.equal(run.deliveryPermission, "copy_only");
  if (item.name === "unavailable-judge") assert.ok(run.reviewReasons.includes("optional_judge_unavailable"));
  if (item.name !== "missing-model") {
    const context = await store.getContext(session.tenantId, run.scopeId);
    assert.ok(context.durableSummary.sourceRefs.some(ref => ref.messageId === input.expectedLatestMessageId));
  }
  if (item.name === "greeting") {
    await service.feedback({ session, runId: run.runId, decision: "approved_unchanged", finalReply: run.customerDraft });
    const copied = await service.copied({ session, runId: run.runId });
    assert.ok(copied.approvedAt && copied.copiedAt && !copied.verifiedSentAt);
  }
  rows.push({ case: item.name, availability: run.availability, delivery: run.deliveryPermission, review: run.reviewReasons, reason: run.reason, reply: run.customerDraft });
}

const noDuplicate = makeCase("answered", [{ from: "ulo", body: "Hi" }, { from: "uno", body: "Hello!" }]);
const answered = await noDuplicate.service.create(noDuplicate.input);
assert.equal(answered.availability, "no_reply");
rows.push({ case: "already-answered", availability: answered.availability, delivery: answered.deliveryPermission, review: answered.reviewReasons, reason: answered.reason, reply: null });

console.log("# Synthetic support scenarios\n");
console.log("Run `node scripts/support-assist-scenarios.mjs` with Node 24+ to reproduce these service-level checks. Synthetic wording does not measure the live Luna model.\n");
for (const row of rows) {
  console.log(`## ${row.case}\n`);
  console.log(`Availability: ${row.availability}; delivery: ${row.delivery}; review: ${row.review.join(", ") || "none"}; reason: ${row.reason ?? "none"}.\n`);
  if (row.reply) console.log(`> ${row.reply.replaceAll("\n", "\n> ")}\n`);
}
console.log("Approval-rate gate: unmeasured. No approved historical conversation/reply examples were supplied.\n");
