import test from "node:test";
import assert from "node:assert/strict";
import { validateClaimGrounding } from "./support-claim-grounding.mjs";
import { SUPPORT_COURTESY_PHRASES } from "./support-reply-courtesy.mjs";

const packet = { policies: [{ policyId: "device-rule", content: "One license is used per device. Verify the customer's device before advising." }], evidence: [{ id: "evidence:onlineState", key: "onlineState", value: true }], transcript: [{ id: "m2", body: "Tecno Pop 20, Android 15" }], examples: [{ exampleId: "prior-example" }] };
const draft = "Thanks for sharing the model and Android version. One license is used per device. Is this a separate device?\n\nRegards";
const output = { customerDraft: draft, usedPolicyIds: ["device-rule"], claimSupport: [{ claim: "One license is used per device. Is this a separate device?", sourceIds: ["device-rule"] }] };

test("every substantive span needs exact, nonempty supplied support while courtesy stays uncited", () => {
  assert.equal(validateClaimGrounding(output, packet), true);
  for (const changes of [
    { claimSupport: [] },
    { claimSupport: [{ claim: output.claimSupport[0].claim, sourceIds: [] }] },
    { claimSupport: [{ claim: "One license is used per device.", sourceIds: ["device-rule"] }] },
    { claimSupport: [{ claim: "A paraphrase absent from the draft", sourceIds: ["device-rule"] }] },
    { claimSupport: [{ claim: output.claimSupport[0].claim, sourceIds: ["invented"] }] },
    { claimSupport: [{ claim: output.claimSupport[0].claim, sourceIds: ["prior-example"] }] },
    { usedPolicyIds: [] },
    { customerDraft: draft.replace("Is this", "Your withdrawal is approved. Is this") },
  ]) assert.equal(validateClaimGrounding({ ...output, ...changes }, packet), false, JSON.stringify(changes));
  assert.equal(validateClaimGrounding({ customerDraft: "I hear you.\n\nRegards", usedPolicyIds: [], claimSupport: [] }, packet), true);
});

test("policy and customer reports cannot establish an unknown current ULO account status", () => {
  for (const sourceIds of [["device-rule"], ["m2"], ["evidence:onlineState"]]) {
    const customerDraft = "Your withdrawal is queued.";
    assert.equal(validateClaimGrounding({ customerDraft, usedPolicyIds: ["device-rule"], claimSupport: [{ claim: customerDraft, sourceIds }] }, packet), false);
  }
  assert.equal(validateClaimGrounding({ customerDraft: "Your withdrawal is queued.", usedPolicyIds: ["device-rule"], claimSupport: [{ claim: "Your withdrawal", sourceIds: ["device-rule"] }, { claim: "is queued.", sourceIds: ["m2"] }] }, packet), false, "splitting the assertion cannot hide its account scope");
});

test("a legitimate citation ID is insufficient when its source text does not overlap the substantive claim", () => {
  const customerDraft = "Reinstalling the app keeps your license and saved data.";
  const value = {
    customerDraft,
    usedPolicyIds: [],
    claimSupport: [{ claim: customerDraft, sourceIds: ["m2"] }],
  };
  assert.equal(validateClaimGrounding(value, packet), false);
  assert.equal(validateClaimGrounding({
    ...value,
    customerDraft: "Tecno Pop 20 is the model you shared.",
    claimSupport: [{ claim: "Tecno Pop 20 is the model you shared.", sourceIds: ["m2"] }],
  }, packet), true, "lexical source overlap permits a supported claim while leaving entailment to human review");
});

test("status questions and claims contradicted by source negation fail closed", () => {
  const unsupportedQuestion = "Is this account verified?";
  assert.equal(validateClaimGrounding({
    customerDraft: unsupportedQuestion,
    usedPolicyIds: [],
    claimSupport: [{ claim: unsupportedQuestion, sourceIds: ["m2"] }],
  }, { ...packet, transcript: [{ id: "m2", body: "Customer asks about a phone restart." }] }), false);

  for (const [claim, source] of [
    ["The app is working.", "The app is not working."],
    ["The customer paid 20 USD.", "The customer did not pay 20 USD."],
  ]) {
    assert.equal(validateClaimGrounding({
      customerDraft: claim,
      usedPolicyIds: [],
      claimSupport: [{ claim, sourceIds: ["m2"] }],
    }, { ...packet, transcript: [{ id: "m2", body: source }] }), false, claim);
  }
  const supportedNegative = "The app is not working.";
  assert.equal(validateClaimGrounding({
    customerDraft: supportedNegative,
    usedPolicyIds: [],
    claimSupport: [{ claim: supportedNegative, sourceIds: ["m2"] }],
  }, { ...packet, transcript: [{ id: "m2", body: "The app is not working." }] }), true);
});

test("source coverage handles multiline text, punctuation, repeated spans and partial omissions", () => {
  const customerDraft = "Your phone model is Tecno Pop 20.\n\nWhat do you see in the app?\n\nRegards";
  const value = { customerDraft, usedPolicyIds: [], claimSupport: [{ claim: "Your phone model is Tecno Pop 20.", sourceIds: ["m2"] }, { claim: "What do you see in the app?", sourceIds: ["m2"] }] };
  assert.equal(validateClaimGrounding(value, packet), true);
  assert.equal(validateClaimGrounding({ ...value, customerDraft: customerDraft.replace("What do you", "You have received 20 rewards. What do you") }, packet), false);
  assert.equal(validateClaimGrounding({ ...value, customerDraft: "𝔘𝔫𝔰𝔬𝔲𝔯𝔠𝔢𝔡." , claimSupport: [] }, packet), false, "Unicode letters outside the BMP still require source coverage");
});

test("reviewed courtesy phrases and bounded greeting prefixes do not exempt substantive or named text", () => {
  for (const phrase of SUPPORT_COURTESY_PHRASES) {
    assert.equal(validateClaimGrounding({ customerDraft: `${phrase}!`, usedPolicyIds: [], claimSupport: [] }, packet), true, phrase);
  }
  for (const customerDraft of ["You're welcome! Glad that helped. Best", "Hi there, thanks for the update! Regards", "Hi there, one license is used per device. Let me know if you need anything else! Best"]) {
    const claimSupport = customerDraft.includes("one license") ? [{ claim: "one license is used per device.", sourceIds: ["device-rule"] }] : [];
    assert.equal(validateClaimGrounding({ customerDraft, usedPolicyIds: ["device-rule"], claimSupport }, packet), true, customerDraft);
  }
  for (const customerDraft of ["Hi Mark, thanks for the update!", "Hi your account, thanks!", "Hi there, your withdrawal is approved.", "Happy to help with 20 rewards.", "Let me know if your account is approved.", "You're welcome! Your withdrawal is queued.", "Best, your account is verified", "Hi there, your node reconnects tomorrow."]) {
    assert.equal(validateClaimGrounding({ customerDraft, usedPolicyIds: [], claimSupport: [] }, packet), false, customerDraft);
  }
});

test("claim matching tolerates quote typography only and preserves account evidence scope", () => {
  const customerDraft = 'Hi there, it’s showing “Loading”. Best';
  const value = { customerDraft, usedPolicyIds: [], claimSupport: [{ claim: 'it\'s showing "Loading".', sourceIds: ["m2"] }] };
  assert.equal(validateClaimGrounding(value, { ...packet, transcript: [{ id: "m2", body: 'The app is showing "Loading".' }] }), true);
  assert.equal(value.customerDraft, customerDraft, "matching never edits the displayed draft");
  for (const [draftText, claim] of [["𝟏 license per device.", "1 license per device."], ["The app—shows Loading.", "The app-shows Loading."], ["The app is working.", "The app is not working."], ["The app is working.", "A paraphrase"]]) {
    assert.equal(validateClaimGrounding({ customerDraft: draftText, usedPolicyIds: [], claimSupport: [{ claim, sourceIds: ["m2"] }] }, packet), false, draftText);
  }
  const accountDraft = "Hi there, your withdrawal is queued. Best";
  const accountValue = { customerDraft: accountDraft, usedPolicyIds: [], claimSupport: [{ claim: "your withdrawal is queued.", sourceIds: ["m2"] }] };
  assert.equal(validateClaimGrounding(accountValue, packet), false);
  const verified = { ...packet, evidence: [...packet.evidence, { id: "verified-withdrawal", value: "queued", scope: { subject: "ulo_account" } }] };
  assert.equal(validateClaimGrounding({ ...accountValue, claimSupport: [{ claim: "your withdrawal is queued.", sourceIds: ["verified-withdrawal"] }] }, verified), true);
});
