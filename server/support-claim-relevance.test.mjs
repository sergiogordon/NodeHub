// Source checks against the real policy pack: what must stay blocked, and the
// ordinary replies that the whole-policy comparison used to refuse.
import assert from "node:assert/strict";
import test from "node:test";
import { validateClaimGrounding } from "./support-claim-grounding.mjs";
import { supportReplyPolicyPackWithExtra } from "./support-reply-draft.mjs";
import { deterministicRules } from "./typesafe-jev.mjs";

// The engine flattens policy text onto one line before this check, so every case
// runs on both forms.
for (const [form, shape] of [["as written", text => text], ["flattened", text => text.replace(/\s+/g, " ").trim()]]) {
const pack = supportReplyPolicyPackWithExtra().map(({ policyId, content }) => ({ policyId, content: shape(content) }));
const ids = pack.map(policy => policy.policyId);
const packet = { policies: pack, evidence: [], transcript: [{ id: "m1", body: "My uptime shows 0% but the app is open all day. What can I do?" }] };
const check = (claim, sourceIds, extra = {}) => validateClaimGrounding({ customerDraft: claim, usedPolicyIds: ids, claimSupport: [{ claim, sourceIds }], ...extra }, packet);

test(`${form}: ordinary guidance is accepted from a policy that also contains prohibitions`, () => {
  for (const [claim, source] of [
    ["Please keep the app running in the background and avoid force-closing it.", "uptime"],
    ["Open the app daily and stay connected to Wi-Fi or mobile data.", "uptime"],
    ["Keep Unetwork running in the background and avoid force-closing the app.", "ccv-runtime-skill-1"],
    ["On the new device, sign in with the same email, open Work, select the license, and tap Bind Device.", "bind-unbind-rebind"],
    ["The CCV lease split is 55 percent for the ULO and 45 percent for CCV when the verified lease agrees.", "ccv-commercial"],
    ["There are no guaranteed reward amounts.", "low-rewards"],
    ["Rewards may vary with uptime, available tasks, location, carrier, and device eligibility.", "low-rewards"],
    ["Tasks vary by country, carrier, SIM or plan, and client demand.", "no-tasks-calls"],
    ["CCV does not run Unetwork or control rewards, tasks, or withdrawals.", "ccv-roles"],
    ["Confirm the app is current and that your internet connection is stable.", "ccv-runtime-skill-1"],
    ["Keep Unetwork running in the background, avoid force-closing it, disable battery optimization, and confirm the license is active and bound.", "ccv-runtime-skill-1"],
    ["If the issue continues, contact support@unetwork.io with your app email, device model, app version, country, and a screenshot showing 0 uptime.", "ccv-runtime-skill-1"],
    ["Task availability can vary by country, carrier, SIM/plan, device eligibility, client demand, route inventory, and network requirements.", "ccv-runtime-skill-1"],
    ["Unetwork is demand-driven.", "ccv-runtime-skill-1"],
    ["Your uptime shows 0% while the app is open all day.", "m1"],
  ]) assert.equal(check(claim, [source]), true, claim);
});

test(`${form}: a claim that reverses the policy it cites stays blocked`, () => {
  for (const [claim, source] of [
    ["There are guaranteed reward amounts.", "low-rewards"],
    ["Rewards are guaranteed.", "low-rewards"],
    ["Approval and payment are guaranteed.", "five-dollar-match"],
    ["Ask an eligible operator to buy activation credits.", "ccv-commercial"],
    ["You should buy activation credits.", "ccv-commercial"],
    ["CCV runs Unetwork and controls rewards, tasks, and withdrawals.", "ccv-roles"],
    ["CCV processed, reversed, or refunded the withdrawal.", "failed-withdrawals"],
    ["Promise tasks by a date and recommend random SIM purchases.", "no-tasks-calls"],
    ["Force-close the app and do not keep it running in the background.", "uptime"],
    ["Do not open the app daily.", "uptime"],
    ["Keep the app running in the background but never enable notifications or stay connected to Wi-Fi.", "uptime"],
    ["Share your password, OTP, private key, or seed phrase.", "login-access"],
  ]) assert.equal(check(claim, [source]), false, claim);
});

test(`${form}: words gathered from unrelated parts of a long policy are not support`, () => {
  for (const claim of [
    "Scout rewards cover your withdrawal costs.",
    "Runner carrier charges are reimbursed by crypto withdrawal.",
    "Your license earns 45 percent after 14 days of inactivity.",
    "KYC approval increases your daily reward rate.",
    "CCV will reward your device with activation payment.",
  ]) for (const source of ids) assert.equal(check(claim, [source]), false, `${claim} / ${source}`);
});

test(`${form}: one supported sentence never carries an unsupported one in the same claim`, () => {
  const supported = "Open the app daily and stay connected to Wi-Fi or mobile data.";
  for (const added of ["Your license earns double rewards.", "Reinstalling restores lost rewards.", "Approved.", "It is guaranteed."]) {
    assert.equal(check(`${supported} ${added}`, ["uptime"]), false, added);
    assert.equal(check(`${supported.slice(0, -1)}, and ${added[0].toLowerCase()}${added.slice(1)}`, ["uptime"]), false, `joined: ${added}`);
  }
});

test(`${form}: numbers must come from the supporting text`, () => {
  for (const [claim, source] of [
    ["CCV may revoke a license after 30 days of inactivity.", "inactivity-license-rules"],
    ["The CCV lease split is ULO 70 percent and CCV 30 percent when the verified lease agrees.", "ccv-commercial"],
    ["The guidance reports a 50 USD crypto minimum and a 200 USD bank minimum when bank withdrawals are available.", "withdrawals"],
  ]) assert.equal(check(claim, [source]), false, claim);
  assert.equal(check("CCV may revoke a license after 14 days of inactivity.", ["inactivity-license-rules"]), true);
});

test(`${form}: a sentence that ends in a number keeps it`, () => {
  const source = shape("Check connection on source page 1. Essential native clause 2.\nSteps:\n1. Open the app settings.\n2. Clear the saved cache.");
  const run = claim => validateClaimGrounding({ customerDraft: claim, usedPolicyIds: ["p"], claimSupport: [{ claim, sourceIds: ["p"] }] }, { policies: [{ policyId: "p", content: source }], evidence: [], transcript: [] });
  for (const claim of ["Check connection on source page 1.", "Essential native clause 2.", "Open the app settings.", "Clear the saved cache."]) assert.equal(run(claim), true, claim);
  for (const claim of ["Check connection on source page 3.", "Essential native clause 7."]) assert.equal(run(claim), false, claim);
});

test(`${form}: a cited courtesy needs no support, and cannot hide other words or an unknown source`, () => {
  const body = "Open the app daily and stay connected to Wi-Fi or mobile data.";
  const draft = `Hi, thanks for reaching out. ${body} I hope this helps!`;
  const value = courtesy => ({ customerDraft: draft, usedPolicyIds: ids, claimSupport: [{ claim: "Hi, thanks for reaching out.", sourceIds: courtesy }, { claim: "I hope this helps!", sourceIds: courtesy }, { claim: body, sourceIds: ["uptime"] }] });
  assert.equal(validateClaimGrounding(value(["m1"]), packet), true);
  assert.equal(validateClaimGrounding(value(["invented"]), packet), false);
  assert.equal(validateClaimGrounding(value([]), packet), false);
  for (const text of ["Thanks for reaching out, your rewards doubled.", "I hope this helps you earn $50."]) assert.equal(check(text, ["m1"]), false, text);
});

test(`${form}: declining a guarantee is allowed and every form of making one is not`, () => {
  const rule = draft => deterministicRules({ draft, sendAuthorized: true }).includes("prohibited_guarantee");
  for (const draft of [
    "I understand wanting a clear expectation, but I can't promise you'll earn $100 this month.",
    "There are no guaranteed reward amounts, but the goal is to reward users for helping verify and strengthen telecom infrastructure.",
    "There are no guaranteed rewards.",
    "We cannot guarantee $100 per month.",
  ]) assert.equal(rule(draft), false, draft);
  for (const draft of [
    "I promise you'll earn $100 this month.",
    "There are guaranteed reward amounts.",
    "There are no guaranteed reward amounts, but I guarantee $100.",
    "There are no guaranteed reward amounts except a guaranteed $100.",
    "There are no guaranteed rewards, you will earn $100.",
    "I can't promise $200, you will earn $100.",
    "I can't promise $200 you will earn $100.",
    "I can't promise $200 you'll receive $100.",
    "I can't promise $200 you will definitely receive $100.",
    "I can't promise $200 expect $100 guaranteed.",
    "We cannot guarantee you will earn $200 you get a guaranteed $100.",
    "I can't promise you'll earn $200 this month you will earn $100.",
    "I can't promise you'll earn $200 you will earn $100.",
    "I can't promise you'll earn $200 and you will earn $100.",
    "No doubt you will earn $100.",
    "I can't promise $200 - a fixed amount of $100 is yours.",
  ]) assert.equal(rule(draft), true, draft);
});

test(`${form}: sweep: policy sentences are accepted, and reversed, misattributed or padded ones are not`, () => {
  const count = { verbatim: [0, 0], reversed: [0, 0], wrongSource: [0, 0], padded: [0, 0] };
  const add = (key, accepted) => { count[key][1] += 1; if (accepted) count[key][0] += 1; };
  const policies = pack.filter(policy => !/^ccv-runtime|style-guide/.test(policy.policyId));
  for (const policy of policies) for (const raw of policy.content.split(/(?<=[.!?])\s+/)) {
    const sentence = raw.trim();
    // Account-status wording needs account evidence, checked separately.
    if (sentence.length < 25 || /\b(?:your|the) (?:account|withdrawal)/i.test(sentence)) continue;
    const accepted = check(sentence, [policy.policyId]);
    add("verbatim", accepted);
    const negated = /\b(?:do not|does not|not|never|no)\b ?/gi;
    const reversed = negated.test(sentence) ? sentence.replace(negated, "") : sentence.replace(/\b(may|can|is|are|must|only|covers|requires|vary|has)\b/i, "$1 not");
    if (reversed !== sentence) add("reversed", check(reversed, [policy.policyId]));
    for (const other of policies) if (other !== policy) add("wrongSource", check(sentence, [other.policyId]));
    for (const extra of ["Your license earns double rewards.", "Reinstalling restores lost rewards.", "Your refund was approved yesterday."]) if (accepted) add("padded", check(`${sentence} ${extra}`, [policy.policyId]));
  }
  const report = JSON.stringify(count);
  assert.ok(count.verbatim[1] >= 60 && count.verbatim[0] === count.verbatim[1], report);
  assert.ok(count.reversed[0] <= 3, report);
  assert.ok(count.wrongSource[0] <= 9, report);
  assert.equal(count.padded[0], 0, report);
});
}
