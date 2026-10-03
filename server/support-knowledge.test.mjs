import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CCV_SUPPORT_RUNTIME_SKILL, CCV_SUPPORT_PACK_VERSION } from "./support-knowledge.mjs";
import { createSupportBrain } from "./support-brain.mjs";
import { supportBrainEvidenceForTarget } from "./bff.mjs";

// Keep the dated transcript inside the 48-hour window; these cases verify
// minimization and grounding, independently of when the suite is run.
const fixtureNow = () => Date.parse("2026-10-02T12:00:00Z");

test("runtime knowledge is the complete authored skill plus dated grounding and tone amendments", () => {
  const markdown = readFileSync(new URL("../support/knowledge/unetwork-ccv-support.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(markdown.trimEnd(), CCV_SUPPORT_RUNTIME_SKILL.trimEnd());
  assert.equal(CCV_SUPPORT_PACK_VERSION, "ccv-support-skill-2026-10-02-v1.3");
  const original = CCV_SUPPORT_RUNTIME_SKILL.split("\n## NodeHub runtime amendments")[0].trimEnd().replace("version: 1.3", "version: 1.0");
  assert.equal(original.split("\n").length, 713);
  assert.equal(Buffer.byteLength(original + "\n"), 22002);
  for (const section of ["## U-Grid", "## KYC / Identity Verification", "## ScoutQuest", "## CCV Reward Split", "## Common Reply Patterns", "## Final Quality Check", "One license is used per device.", "separate tone review", "historical guidance", "estimated share"]) assert.ok(CCV_SUPPORT_RUNTIME_SKILL.includes(section), section);
});

test("provider-read freshness does not invent a device measurement time or uptime window", () => {
  const target = { readObservedAt: "2026-10-02T12:00:00Z", status: { uptime: 99.8, isOnline: true } };
  const evidence = supportBrainEvidenceForTarget(target);
  assert.equal(evidence.observedAt, null); assert.equal(evidence.readAt, target.readObservedAt);
  assert.equal(evidence.uptime, undefined); assert.equal(evidence.uptimeWindow, undefined);
  assert.equal(evidence.onlineState, true);
});

test("outbound minimization preserves device facts, order and sources while removing identifiers and labelled personal details", async () => {
  let packet;
  const brain = createSupportBrain({ now: fixtureNow, groundedModelContext: true, exampleRetrievalEnabled: false, draftProvider: { provider: "synthetic-support", modelVersion: "test", async generate(input) { packet = input; return { draft: "Thanks for the details." }; } } });
  await brain.prepare({ tenantId: "private-tenant", threadId: "private-thread", licenseId: "private-license", conversationId: "private-conversation", participantIdentity: "private-participant", unansweredMessageIds: ["provider-message-2"], guidance: "Phone number: +1 (202) 555-0199", messages: [
    { id: "provider-message-1", isMine: true, sentAt: "2026-10-01T10:00:00Z", body: "Which phone model and Android version?" },
    { id: "provider-message-2", isMine: false, sentAt: "2026-10-01T11:00:00Z", body: "My name is Fixture Person; my home address is 123 Test Street; phone number is +1 (202) 555-0199. Tecno Pop 20, Android 15. I restarted my router. My license ID is private-license. https://example.test/people/identifier?access=secret" },
  ] });
  assert.match(packet.latestMessage.body, /Tecno Pop 20, Android 15/);
  assert.match(packet.latestMessage.body, /restarted my router/);
  assert.equal(packet.licenseIdKnown, true); assert.equal(packet.verifiedLicenseId, undefined);
  assert.deepEqual(packet.transcript.map(item => item.id), ["m1", "m2"]);
  assert.deepEqual(packet.unansweredMessageIds, ["m2"]);
  assert.deepEqual(packet.context.sourceRefs.map(item => item.messageId), ["m1", "m2"]);
  assert.doesNotMatch(JSON.stringify(packet), /private-|provider-message-|Fixture Person|123 Test Street|555-0199|example.test|access=secret/);
});

test("historical credentials are removed before model requests even after a benign follow-up", async () => {
  let packet;
  const brain = createSupportBrain({ now: fixtureNow, groundedModelContext: true, exampleRetrievalEnabled: false, draftProvider: { provider: "synthetic-support", modelVersion: "test", async generate(input) { packet = input; return { draft: "Thanks for the update." }; } } });
  await brain.prepare({ tenantId: "fixture-tenant", threadId: "thread-1", licenseId: "license-1", unansweredMessageIds: ["latest"], messages: [
    { id: "secret", isMine: false, sentAt: "2026-10-01T10:00:00Z", body: "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 Bearer abcdefghijklmnopqrstuvwxyz. My email is fixture@example.test" },
    { id: "answered", isMine: true, sentAt: "2026-10-01T10:01:00Z", body: "Please keep access details private." },
    { id: "latest", isMine: false, sentAt: "2026-10-01T10:02:00Z", body: "My app is working now." },
  ] });
  assert.ok(packet); assert.doesNotMatch(JSON.stringify(packet), /abcdefghijklmnopqrstuvwxyz|fixture@example.test/);
  assert.match(JSON.stringify(packet), /REDACTED API KEY/); assert.match(JSON.stringify(packet), /REDACTED ACCESS TOKEN/);
});

test("model grounding carries current follow-up and mixed-intent facts without stale tenant context or email", async () => {
  let packet;
  const brain = createSupportBrain({ now: fixtureNow, groundedModelContext: true, exampleRetrievalEnabled: false, draftProvider: { provider: "synthetic-support", modelVersion: "test", async generate(input) { packet = input; return { draft: "Thanks for the detail." }; } } });
  const input = { tenantId: "fixture-tenant", threadId: "thread-1", licenseId: "license-1", conversationId: "conversation-1", participantIdentity: "ulo-1", unansweredMessageIds: ["followup"], messages: [
    { id: "old", body: "How do I run a second license?", sentAt: "2026-10-01T10:00:00Z", isMine: false },
    { id: "question", body: "Which phone model and Android version?", sentAt: "2026-10-01T10:01:00Z", isMine: true },
    { id: "followup", body: "Tecno Pop 20, Android15. My email is fixture@example.test", sentAt: "2026-10-01T10:02:00Z", isMine: false },
  ], evidence: { onlineState: true, boundState: "bound", observedAt: "2026-10-02T12:00:00Z" } };
  await brain.prepare(input);
  assert.equal(packet.transcript.length, 3); assert.match(packet.latestMessage.body, /Tecno Pop 20/);
  assert.doesNotMatch(JSON.stringify(packet), /fixture@example.test|fixture-tenant|ulo-1/);
  assert.equal(packet.evidence.find(item => item.key === "onlineState").observedAt, input.evidence.observedAt);
  assert.ok(packet.unknownFacts.includes("ULO earnings")); assert.equal(packet.examples.length, 0);
  await brain.prepare({ ...input, messages: input.messages.slice(-1) });
  assert.deepEqual(packet.transcript.map(message => message.id), ["m1"]);
});
