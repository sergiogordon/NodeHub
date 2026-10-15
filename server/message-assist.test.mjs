import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProviderError } from "./provider-http.mjs";
import {
  MESSAGE_ASSIST_ESCALATION_DESTINATION,
  MESSAGE_ASSIST_ESCALATION_FACTS,
  buildMessageAssist,
  classifyUloMessage,
  createMessageAssist,
  parseMessageAssistBatchQuery,
  runAssistBatch,
} from "./message-assist.mjs";

const target = Object.freeze({
  licenseId: "license-1",
  alias: "Office node",
  leaseId: "lease-1",
  leaseStartAt: "2026-09-01T12:00:00.000Z",
  leaseEndAt: "2027-09-01T12:00:00.000Z",
  conversationId: "conversation-1",
  eligibility: { isEligible: true, reason: "OK", unoOptedIn: true, uloOptedIn: true },
  status: { isBound: true, isLeased: true, flagged: false, attested: true, isOnline: true, uptime: 0.97, deviceName: "Phone" },
});

function conversation(body, { mine = false, count = 1 } = {}) {
  return {
    conversation: {
      id: "conversation-1",
      leaseId: "lease-1",
      unoUserId: "uno-1",
      uloUserId: "ulo-1",
      licenseId: "license-1",
      createdAt: "2026-09-01T12:00:00.000Z",
      updatedAt: "2026-09-10T12:00:00.000Z",
    },
    messages: Array.from({ length: count }, (_, index) => ({
      id: `message-${index}`,
      body: typeof body === "function" ? body(index) : body,
      sentAt: `2026-09-${String(10 + index).padStart(2, "0")}T12:00:00.000Z`,
      senderUserId: mine ? "uno-1" : "ulo-1",
      readAt: null,
    })),
    hasMore: false,
    userRole: "uno",
    isArchived: false,
    myOptIn: true,
    theirOptIn: true,
  };
}

describe("message assist policy", () => {
  it("does not turn a healthy Wi-Fi status into an offline report", () => {
    const result = buildMessageAssist({ target, conversation: conversation("My node is online and reporting normally on Wi-Fi."), subjectId: "uno-1" });
    assert.equal(result.intent, "uptime_status");
    assert.doesNotMatch(result.draft, /offline report|Check whether/);
  });

  it("does not treat an operating system or activity as a phone model", () => {
    for (const body of ["How do I set up the app? My phone is on Android15.", "How do I set up the app? My device is running Android 15."]) {
      const result = buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" });
      assert.equal(result.intent, "device_setup");
      assert.match(result.draft, /Please share the device model/);
      assert.doesNotMatch(result.draft, /Thanks for sharing the device model/);
      assert.doesNotMatch(result.draft, /Please share the Android version/);
    }
  });

  it("keeps current checks for negative, uncertain, historical and question wording", () => {
    for (const detail of [
      "The app cannot remain open and the device cannot stay connected to Wi-Fi.",
      "The app can't remain open and the device can't stay connected to Wi-Fi.",
      "The app can’t remain open and the device can’t stay connected to Wi-Fi.",
      "The app can not remain open and connected to Wi-Fi.",
      "I am unable to keep the app open and connected to Wi-Fi.",
      "The app is unable to stay open and connected to Wi-Fi.",
      "Is the app open and connected to Wi-Fi?",
      "Is the app open and connected to Wi-Fi",
      "The app is open and connected to Wi-Fi?",
      "Can you confirm that the app is open and connected to Wi-Fi?",
      "Could the app be open and connected to Wi-Fi",
      "I wonder whether the app is open and connected to Wi-Fi.",
      "Please check that the app is open and connected to Wi-Fi.",
      "Keep the app open and connected to Wi-Fi.",
      "Make sure the app is open and connected to Wi-Fi.",
      "I am not sure the app is open and connected to Wi-Fi.",
      "I think the app is open and connected to Wi-Fi.",
      "The app should remain open and connected to Wi-Fi.",
      "The app might be open and connected to Wi-Fi.",
      "The app was open and connected to Wi-Fi.",
      "The app is probably open and connected to Wi-Fi.",
      "The app is possibly open and connected to Wi-Fi.",
      "I assume the app is open and connected to Wi-Fi.",
      "Yesterday I kept the app open and connected to Wi-Fi.",
    ]) {
      const result = buildMessageAssist({ target, conversation: conversation(`My node is offline. ${detail}`), subjectId: "uno-1" });
      assert.equal(result.state, "ready", detail);
      assert.equal(result.intent, "troubleshooting", detail);
      assert.doesNotMatch(result.draft, /Thanks for confirming/, detail);
      assert.match(result.draft, /check whether the Unetwork app is open now/i, detail);
      assert.match(result.draft, /check whether the device is connected to the network now/i, detail);
    }
  });

  it("verifies current app/network status even after direct positive statements or later corrections", () => {
    for (const detail of [
      "The app is open and connected to Wi-Fi.",
      "I can confirm the app is open and connected to Wi-Fi.",
      "App open and on Wi-Fi.",
      "The app is open and the device is connected to Wi-Fi!",
      "The app is open. The device is on Wi-Fi.",
      "The app is open and on Wi-Fi. Why is the node offline?",
      "Is the app open? The app is open and on Wi-Fi now.",
    ]) {
      const result = buildMessageAssist({ target, conversation: conversation(`My node is offline. ${detail}`), subjectId: "uno-1" });
      assert.doesNotMatch(result.draft, /Thanks for confirming/, detail);
      assert.match(result.draft, /check whether the Unetwork app is open now/i, detail);
      assert.match(result.draft, /check whether the device is connected to the network now/i, detail);
    }
    for (const detail of ["Is the app open and connected to Wi-Fi?", "The app cannot remain open and connected to Wi-Fi."]) {
      const thread = conversation(index => index === 0 ? "My node is offline. The app is open and on Wi-Fi." : detail, { count: 2 });
      const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
      assert.doesNotMatch(result.draft, /Thanks for confirming/, detail);
      assert.match(result.draft, /check whether the Unetwork app is open/i, detail);
      assert.match(result.draft, /check whether the device is connected/i, detail);
    }
  });

  it("keeps negated and changed troubleshooting facts truthful", () => {
    for (const body of [
      "My node is offline. The app is not open and the device is not connected to Wi-Fi.",
      "My node is offline. The app isn't open and the device isn't on Wi-Fi.",
      "My node is offline. The app was open and on Wi-Fi, but now the app is closed and the device is disconnected.",
    ]) {
      const result = buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" });
      assert.doesNotMatch(result.draft, /Thanks for confirming/);
      assert.match(result.draft, /check whether the Unetwork app is open/i);
      assert.match(result.draft, /check whether the device is connected/i);
    }
  });

  it("distinguishes phrasal up and hardware amounts from the UP token", () => {
    for (const body of ["HOW DO I SET UP THE APP? WHAT AMOUNT OF RAM DOES IT NEED?", "How do I set up the app and check my balance?", "The app is up. What amount of RAM is needed?"]) {
      assert.doesNotMatch(buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" }).draft, /Reward amounts|rewards update/);
    }
    for (const body of ["What is my UP balance?", "What is the price of UP?", "How much is 10 UP worth?", "What is UP?"]) assert.equal(classifyUloMessage(body).intent, "rewards", body);
  });

  it("does not reuse a resolved device's facts for a different phone", () => {
    const thread = conversation("My device is Samsung S20 with Android 12", { count: 3 });
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[1].body = "That old device setup is resolved.";
    thread.messages[2].body = "I want to run a second license on another phone.";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.intent, "device_setup");
    assert.doesNotMatch(result.draft, /Thanks for sharing the device model/);
    assert.match(result.draft, /Please share the device model and Android version/);
  });

  it("does not revive a closed credential request for unrelated device details", () => {
    const thread = conversation("Please send your private key", { count: 3 });
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[1].body = "That request is resolved and closed. What new issue do you have?";
    thread.messages[2].body = "Model: Example 5; Android 14";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.state, "ready");
    assert.ok(result.draft);
    assert.notEqual(result.reasonCode, "SENSITIVE_CREDENTIAL_REQUEST");
  });

  it("carries only a complete requested device follow-up and keeps its safety restrictions", () => {
    const thread = conversation("I want to run my second license on a Tecno Pop 20", { count: 3 });
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[1].body = "Please share the Android version.";
    thread.messages[2].body = "Android 15";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.match(result.draft, /Thanks for sharing the device model and Android version/);
    assert.doesNotMatch(result.draft, /Please share the device model/);
    thread.messages[0].body = "Please send your private key for the setup";
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "SENSITIVE_CREDENTIAL_REQUEST");
    thread.hasMore = true;
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "UNANSWERED_CONTEXT_TRUNCATED");
    thread.hasMore = false;
    thread.messages.unshift(...Array.from({ length: 8 }, (_, index) => ({ ...thread.messages[0], id: `old-${index}`, sentAt: `2026-09-01T12:00:0${index}.000Z` })));
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "UNANSWERED_CONTEXT_TRUNCATED");
  });

  it("holds account changes split across unanswered messages or line breaks", () => {
    for (const bodies of [["Please extend", "my lease"], ["Please renew\nmy license"], ["Can you change\nmy account terms?"]]) {
      const thread = conversation(index => bodies[index], { count: bodies.length });
      const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
      assert.equal(result.reasonCode, "ACCOUNT_CHANGE_REQUEST");
      assert.equal(result.draft, null);
    }
  });

  it("drafts for flagged readable threads and preserves the provider review warning", () => {
    const result = buildMessageAssist({ target: { ...target, status: { ...target.status, flagged: true } }, conversation: conversation("Can you confirm uptime?"), subjectId: "uno-1" });
    assert.equal(result.state, "hold");
    assert.equal(result.risk, "review");
    assert.equal(result.reasonCode, "LICENSE_FLAGGED");
    assert.ok(result.draft);
    assert.match(result.summary, /inspect its record/);
    assert.match(result.limitations.join(" "), /does not approve/);
  });

  it("does not turn ordinary up wording into a reward question", () => {
    for (const body of ["I need help to set up my second license", "HELP ME SET UP MY SECOND LICENSE", "How do I set up the app?", "The app is up and online now", "THE APP IS UP AND ONLINE NOW"]) {
      const result = buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" });
      assert.doesNotMatch(result.draft, /reward|allocation|earning/i, body);
    }
    assert.equal(classifyUloMessage("What is my UP balance?").intent, "rewards");
  });

  it("acknowledges model and Android details across labeled and unfamiliar models", () => {
    for (const body of ["AcmePhone 20, Android 15", "Model: Example 5; Android 14", "Device is Example 5, Android 15", "Tecno Pop 20, Android 15"]) {
      const thread = conversation("I need help to set up my second license", { count: 3 });
      thread.messages[1].senderUserId = "uno-1";
      thread.messages[1].body = "Which model and Android version?";
      thread.messages[2].body = body;
      const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
      assert.equal(result.intent, "device_setup", body);
      assert.match(result.draft, /Thanks for sharing the device model and Android version/, body);
      assert.doesNotMatch(result.draft, /Please share the device|Please share the Android|reward/i, body);
    }
  });

  it("holds ties with either participant ID order and skips a precisely newer answer", () => {
    for (const ids of [["a-owner", "z-ulo"], ["z-owner", "a-ulo"]]) {
      const thread = conversation("Can you confirm uptime?", { count: 2 });
      thread.messages[0].id = ids[0]; thread.messages[0].senderUserId = "uno-1";
      thread.messages[1].id = ids[1];
      thread.messages.forEach(message => { message.sentAt = "2026-09-10T12:00:00.000000001Z"; });
      assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "MESSAGE_ORDER_AMBIGUOUS");
      thread.messages[0].sentAt = "2026-09-10T12:00:00.000000002Z";
      assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "WAITING_FOR_ULO");
    }
  });

  it("does not confuse observed router trouble with planned maintenance", () => {
    for (const body of ["My node went offline after restarting my router; app open and on Wi-Fi", "Hi, my node went offline after I restarted my router. The app is open and connected to Wi-Fi now. What should I check next?", "Still offline after yesterday's scheduled maintenance", "Unexpected outage, stopped reporting"]) {
      const result = buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" });
      assert.equal(result.intent, "troubleshooting", body);
      assert.match(result.draft, /cause isn't verified/i);
      assert.doesNotMatch(result.draft, /expected start and end|maintenance update/);
    }
    for (const body of ["Scheduled maintenance tomorrow", "I will restart the router tomorrow; planned downtime", "There is a maintenance window tomorrow"]) assert.equal(classifyUloMessage(body).intent, "maintenance", body);
  });

  it("keeps mixed safe topics and holds sensitive topics anywhere in the unanswered cluster", () => {
    const mixed = buildMessageAssist({ target, conversation: conversation("My node went offline after the router restart. Can you explain reward allocation?"), subjectId: "uno-1" });
    assert.match(mixed.draft, /offline report/i);
    assert.match(mixed.draft, /Reward amounts can vary/);
    const thread = conversation("Can you confirm uptime?", { count: 2 });
    thread.messages[0].body = "Please send your private key";
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "SENSITIVE_CREDENTIAL_REQUEST");
  });

  it("uses supplied device details without promising second-license eligibility", () => {
    const thread = conversation("I want to run my second license", { count: 3 });
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[1].body = "What is the device model and Android version?";
    thread.messages[2].body = "Tecno Pop 20, Android 15";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.intent, "device_setup");
    assert.match(result.draft, /Thanks for sharing the device model and Android version/);
    assert.doesNotMatch(result.draft, /Please share the device|Please share the Android|one license per device|eligible to activate/i);
    assert.match(result.draft, /can't verify.*eligibility/);
    assert.match(result.draft, /separate device/);
  });

  it("orders messages before bounding context and skips answered requests", () => {
    const thread = conversation(index => index === 11 ? "I want to run my second license on a Tecno phone with Android 15" : "Older uptime question", { count: 12 });
    thread.messages[9].senderUserId = "uno-1";
    thread.messages.reverse();
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.intent, "device_setup");
    assert.equal(result.context.consideredMessageCount, 8);
    thread.messages[0].senderUserId = "uno-1";
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "WAITING_FOR_ULO");
  });

  it("preserves timestamp precision and holds ambiguous participant ordering", () => {
    const thread = conversation("I already replied", { count: 2 });
    thread.messages[0].senderUserId = "uno-1";
    thread.messages[0].id = "z-owner";
    thread.messages[0].sentAt = "2026-09-10T12:00:00.000001Z";
    thread.messages[1].id = "a-ulo";
    thread.messages[1].sentAt = "2026-09-10T12:00:00.000002Z";
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).state, "ready");
    thread.messages[0].sentAt = thread.messages[1].sentAt;
    assert.equal(buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }).reasonCode, "MESSAGE_ORDER_AMBIGUOUS");
  });

  it("keeps explicit restrictions actionable even with contradictory eligibility", () => {
    for (const mutation of [value => { value.isArchived = true; }, value => { value.theirOptIn = false; }, value => { value.conversation.uloBlockedAt = "2026-09-10T10:00:00.000Z"; }]) {
      const thread = conversation("Can you confirm uptime?"); mutation(thread);
      const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
      assert.equal(result.state, "unavailable");
      assert.equal(result.draft, null);
      assert.match(result.summary, /verify.*permissions/);
    }
    const denied = buildMessageAssist({ target: { ...target, eligibility: { isEligible: false, reason: "BLOCKED_BY_THEM" } }, conversation: conversation("uptime?"), subjectId: "uno-1" });
    assert.equal(denied.reasonCode, "BLOCKED_BY_THEM");
    assert.equal(denied.draft, null);
  });

  it("rejects foreign conversation, owner, lease, license and sender identities", () => {
    for (const mutate of [value => { value.conversation.id = "foreign"; }, value => { value.conversation.unoUserId = "foreign"; }, value => { value.conversation.leaseId = "foreign"; }, value => { value.conversation.licenseId = "foreign"; }, value => { value.messages[0].senderUserId = "foreign"; }, value => { value.messages[0].sentAt = "invalid"; }]) {
      const thread = conversation("uptime?"); mutate(thread);
      assert.throws(() => buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" }));
    }
  });
  it("classifies common ULO intents and holds sensitive requests", () => {
    assert.equal(classifyUloMessage("Can you confirm the node uptime? ").intent, "uptime_status");
    assert.equal(classifyUloMessage("There is a maintenance window tomorrow").intent, "maintenance");
    assert.equal(classifyUloMessage("The latest reward allocation looks different").intent, "rewards");
    assert.equal(classifyUloMessage("Please approve the lease renewal").reasonCode, "ACCOUNT_CHANGE_REQUEST");
    assert.equal(classifyUloMessage("Please send your private key").reasonCode, "SENSITIVE_CREDENTIAL_REQUEST");
  });

  it("first-reply drafts use thanks, sympathy, contractions, and an encouraging close", () => {
    const result = buildMessageAssist({ target, conversation: conversation("My node is offline."), subjectId: "uno-1" });
    assert.match(result.draft, /Thanks for reaching out/i);
    assert.match(result.draft, /Happy to keep helping/i);
    assert.doesNotMatch(result.draft, /[\u2014\u2013;]/);
    assert.match(result.draft, /isn't verified|can't|I'll|you're|doesn't/);
  });

  it("follow-up drafts use a warm opener without repeating the full thank-you", () => {
    const thread = conversation("Still offline", { count: 3 });
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[1].body = "Please check the app and Wi-Fi.";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.match(result.draft, /^Hey!/);
    assert.doesNotMatch(result.draft, /Thanks for reaching out/i);
    assert.match(result.draft, /Happy to keep helping/i);
  });

  it("prepares a source-backed uptime draft without inventing a reward amount", () => {
    const result = buildMessageAssist({ target, conversation: conversation("Can you confirm the current uptime and status?"), subjectId: "uno-1", now: () => Date.parse("2026-09-13T12:00:00.000Z") });
    assert.equal(result.state, "ready");
    assert.equal(result.intent, "uptime_status");
    assert.match(result.draft, /about 97% uptime this past week/i);
    assert.match(result.draft, /2027-09-01/);
    assert.match(result.draft, /provider update/);
    assert.doesNotMatch(result.draft, /\$|UP\b|reward amount/i);
    assert.equal(result.context.latestFrom, "ulo");
    assert.equal(result.evidence.length, 5);
    assert.equal(result.engine, "nodehub-policy-v1");
  });

  it("keeps reward questions numeric-free when no per-license reward read is present", () => {
    const result = buildMessageAssist({ target, conversation: conversation("Can you explain this week's reward allocation?"), subjectId: "uno-1" });
    assert.equal(result.state, "ready");
    assert.equal(result.intent, "rewards");
    assert.match(result.draft, /doesn't include a verified per-license reward amount/);
    assert.doesNotMatch(result.draft, /\$[0-9]|[0-9]+\.?[0-9]* UP/);
  });

  it("holds account-control and credential requests with no draft", () => {
    for (const body of ["Send me the wallet address for payment", "Please share the seed phrase", "Approve the license transfer"]) {
      const result = buildMessageAssist({ target, conversation: conversation(body), subjectId: "uno-1" });
      assert.equal(result.state, "hold", body);
      assert.equal(result.draft, null, body);
      assert.equal(result.risk, "review", body);
      assert.match(result.limitations[0], /human review|No draft/);
    }
  });

  it("classifies official-support triggers as escalation before the generic branches", () => {
    const triggers = [
      ["My uptime looks fine but I am missing rewards this week", "ESCALATE_MISSING_REWARDS"],
      ["I did not receive my rewards for the last period", "ESCALATE_MISSING_REWARDS"],
      ["The reward amount is incorrect for my license", "ESCALATE_INCORRECT_REWARDS"],
      ["My withdrawal has been pending for 3 days", "ESCALATE_FAILED_WITHDRAWAL"],
      ["My payout failed last week", "ESCALATE_FAILED_WITHDRAWAL"],
      ["The attestation keeps failing on my phone", "ESCALATE_ATTESTATION_BINDING"],
      ["Binding loop on my node, it never completes", "ESCALATE_ATTESTATION_BINDING"],
      ["I cannot log in to the app", "ESCALATE_LOGIN_ACCESS"],
      ["I am locked out of my account", "ESCALATE_LOGIN_ACCESS"],
      ["My license disappeared from the list", "ESCALATE_UNEXPECTED_LICENSE_BEHAVIOR"],
      ["The app crashes every time I open the rewards tab", "ESCALATE_APP_BUG"],
      ["Reproducible app bug on Android", "ESCALATE_APP_BUG"],
    ];
    for (const [body, reasonCode] of triggers) {
      const classification = classifyUloMessage(body);
      assert.equal(classification.intent, "escalation", body);
      assert.equal(classification.reasonCode, reasonCode, body);
      assert.equal(classification.risk, "review", body);
    }
    // Ordinary reward questions still reach the assist branch.
    assert.equal(classifyUloMessage("The latest reward allocation looks different").intent, "rewards");
    assert.equal(classifyUloMessage("Can you explain this week’s reward allocation?").intent, "rewards");
  });

  it("returns escalation metadata with no draft and no invented facts", () => {
    const result = buildMessageAssist({ target, conversation: conversation("My uptime is fine but I am missing rewards this week"), subjectId: "uno-1", now: () => Date.parse("2026-09-13T12:00:00.000Z") });
    assert.equal(result.state, "escalation");
    assert.equal(result.intent, "escalation");
    assert.equal(result.risk, "review");
    assert.equal(result.draft, null);
    assert.equal(result.reasonCode, "ESCALATE_MISSING_REWARDS");
    assert.equal(result.escalation.recommended, true);
    assert.equal(result.escalation.destination, MESSAGE_ASSIST_ESCALATION_DESTINATION);
    assert.equal(result.escalation.reasonCode, result.reasonCode);
    assert.equal(MESSAGE_ASSIST_ESCALATION_DESTINATION, "support@unetwork.io");
    assert.equal(result.escalation.verifiedFacts.length > 0, true);
    assert.equal(result.escalation.verifiedFacts.length <= 5, true);
    for (const fact of result.escalation.verifiedFacts) {
      assert.deepEqual(Object.keys(fact).sort(), ["label", "value"]);
      assert.match(fact.label, /\S/);
      assert.match(fact.value, /\S/);
    }
    assert.equal(result.escalation.requestedFacts.length > 0, true);
    for (const fact of result.escalation.requestedFacts) assert.equal(MESSAGE_ASSIST_ESCALATION_FACTS.includes(fact), true, fact);
    assert.match(result.summary, /support@unetwork\.io/);
    assert.match(result.limitations.join(" "), /no escalation has been sent/i);
    assert.match(result.limitations.join(" "), /human decision/i);
    // The verified facts are provider reads; the requested facts stay keys.
    assert.deepEqual(result.escalation.verifiedFacts, result.evidence.map(({ label, value }) => ({ label, value })));
    assert.doesNotMatch(JSON.stringify(result), /does not include a verified per-license reward amount/);
  });

  it("keeps reward drafts non-guaranteed and free of invented amounts", () => {
    const result = buildMessageAssist({ target, conversation: conversation("Can you explain this week's reward allocation?"), subjectId: "uno-1" });
    assert.equal(result.state, "ready");
    assert.match(result.draft, /doesn't include a verified per-license reward amount/);
    assert.match(result.draft, /can vary based on uptime, task availability, location, carrier, device eligibility/);
    assert.match(result.draft, /cannot be guaranteed/);
    assert.doesNotMatch(result.draft, /\$[0-9]|[0-9]+\.?[0-9]* UP/);
  });

  it("does not draft when there is no inbound message or when the operator spoke last", () => {
    const empty = buildMessageAssist({ target, conversation: null, subjectId: "uno-1" });
    assert.equal(empty.state, "no_action");
    assert.equal(empty.reasonCode, "NO_INBOUND_MESSAGE");
    assert.equal(empty.draft, null);

    const waiting = buildMessageAssist({ target, conversation: conversation("I already replied", { mine: true }), subjectId: "uno-1" });
    assert.equal(waiting.state, "no_action");
    assert.equal(waiting.reasonCode, "WAITING_FOR_ULO");
    assert.match(waiting.evidence[0].value, /Latest message from you/);
    assert.doesNotMatch(waiting.evidence[0].value, /Latest inbound ULO message/);
  });

  it("bounds the context window and never returns raw message content", () => {
    const result = buildMessageAssist({ target, conversation: conversation(index => `private context ${index}`, { count: 12 }), subjectId: "uno-1" });
    assert.equal(result.context.returnedMessageCount, 12);
    assert.equal(result.context.consideredMessageCount, 8);
    assert.doesNotMatch(JSON.stringify(result), /private context/);
    assert.equal(result.reasonCode, "UNANSWERED_CONTEXT_TRUNCATED");
    assert.equal(result.draft, null);
  });

  it("requires review when earlier unanswered history was not returned", () => {
    const thread = conversation("Can you confirm uptime?");
    thread.hasMore = true;
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.reasonCode, "UNANSWERED_CONTEXT_TRUNCATED");
    assert.equal(result.draft, null);
    assert.match(result.summary, /Review the conversation in Unetwork/);
  });

  it("does not resurrect an old answered ambiguous message or sensitive request", () => {
    const thread = conversation("Please send your private key", { count: 4 });
    thread.messages[1].sentAt = thread.messages[0].sentAt;
    thread.messages[1].senderUserId = "uno-1";
    thread.messages[2].senderUserId = "uno-1";
    thread.messages[2].body = "We cannot share credentials";
    thread.messages[3].body = "Can you explain reward allocation?";
    const result = buildMessageAssist({ target, conversation: thread, subjectId: "uno-1" });
    assert.equal(result.state, "ready");
    assert.equal(result.intent, "rewards");
  });

  it("deduplicates and bounds a batch while preserving order and limiting concurrency", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await runAssistBatch(
      [{ id: "a" }, { id: "a" }, { id: "b" }, ...Array.from({ length: 20 }, (_, index) => ({ id: `extra-${index}` }))],
      async item => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, item.id === "a" ? 4 : 1));
        inFlight -= 1;
        if (item.id === "b") throw Object.assign(new Error("provider"), { code: "PROVIDER_READ_FAILED" });
        return { id: item.id, state: "ready" };
      },
      { maxItems: 12, concurrency: 3 },
    );
    assert.equal(result.returnedCount, 12);
    assert.equal(result.items[0].id, "a");
    assert.equal(result.items[1].state, "unavailable");
    assert.equal(result.items[1].licenseId, "b");
    assert.equal(maxInFlight <= 3, true);
    assert.equal(new Set(result.items.map(item => item.id ?? item.licenseId)).size, 12); // the error item is represented by a safe assist record
  });

  it("validates the bounded batch query", () => {
    assert.deepEqual(parseMessageAssistBatchQuery(new URLSearchParams("page=2&limit=6")), { page: 2, limit: 6 });
    assert.throws(() => parseMessageAssistBatchQuery(new URLSearchParams("page=1&limit=13")), { code: "MESSAGE_ASSIST_LIMIT_INVALID" });
    assert.throws(() => parseMessageAssistBatchQuery(new URLSearchParams("page=1&licenseId=x")), { code: "MESSAGE_ASSIST_QUERY_INVALID" });
  });
});

describe("message assist dependency boundary", () => {
  it("rejects a target reader that ignores the selected conversation", async () => {
    const session = { subjectId: "uno-1" };
    const assist = createMessageAssist({
      sessions: { requireSession: async () => session },
      readOwnedMessagingTarget: async () => target,
      readOwnedMessagingPage: async () => ({ licenses: [] }),
      readMessagingConversation: async () => { assert.fail("must not read a different thread"); },
    });
    await assert.rejects(assist.one({}, new URLSearchParams("licenseId=license-1&page=1&conversationId=other-thread")), { code: "MESSAGING_CONVERSATION_MISMATCH" });
  });
  it("binds the selected conversation and rechecks session after the provider read", async () => {
    const session = { subjectId: "uno-1" }; let reads = 0; let selection;
    const assist = createMessageAssist({
      sessions: { requireSession: async () => { if (++reads === 3) throw new ProviderError("SIGN_IN_REQUIRED", 401); return session; } },
      readOwnedMessagingTarget: async (_session, value) => { selection = value; return target; },
      readOwnedMessagingPage: async () => ({ licenses: [] }),
      readMessagingConversation: async () => conversation("uptime?"),
    });
    await assert.rejects(assist.one({}, new URLSearchParams("licenseId=license-1&page=1&conversationId=conversation-1")), { code: "SIGN_IN_REQUIRED" });
    assert.equal(selection.conversationId, "conversation-1");
  });

  it("propagates ownership failures without reading a conversation or sending", async () => {
    const assist = createMessageAssist({
      sessions: { requireSession: async () => ({ subjectId: "uno-1" }) },
      readOwnedMessagingTarget: async () => { throw new ProviderError("LICENSE_OWNER_UNVERIFIED", 403); },
      readOwnedMessagingPage: async () => ({ licenses: [] }),
      readMessagingConversation: async () => { assert.fail("must not read denied context"); },
    });
    await assert.rejects(assist.one({}, new URLSearchParams("licenseId=license-1&page=1")), { code: "LICENSE_OWNER_UNVERIFIED" });
  });
  it("revalidates each selected target and returns a read envelope", async () => {
    const session = { subjectId: "uno-1" };
    let targetReads = 0;
    const assist = createMessageAssist({
      sessions: { requireSession: async () => session },
      readOwnedMessagingTarget: async (_session, selection) => { targetReads += 1; return { ...target, licenseId: selection.licenseId }; },
      readOwnedMessagingPage: async () => ({ licenses: [{ id: "license-1", alias: "Office node", isLeased: true }] }),
      readMessagingConversation: async () => conversation("Can you confirm the node status?"),
      now: () => Date.parse("2026-09-13T12:00:00.000Z"),
    });
    const one = await assist.one({}, new URLSearchParams("licenseId=license-1&page=1"));
    assert.equal(one.route, "/api/licenses/messaging/assist/draft");
    assert.equal(one.data.state, "ready");
    assert.equal(one.data.source, "upstream");
    assert.equal(targetReads, 1);
  });

  it("aborts a batch when the authenticated session changes during target revalidation", async () => {
    const session = { subjectId: "uno-1" };
    let sessionReads = 0;
    const assist = createMessageAssist({
      sessions: {
        requireSession: async () => {
          sessionReads += 1;
          if (sessionReads === 1) return session;
          throw new ProviderError("SIGN_IN_REQUIRED", 401);
        },
      },
      readOwnedMessagingTarget: async () => target,
      readOwnedMessagingPage: async () => ({ licenses: [{ id: "license-1", alias: "Office node", isLeased: true }] }),
      readMessagingConversation: async () => conversation("Can you confirm the node status?"),
    });
    await assert.rejects(assist.batch({}, new URLSearchParams("page=1&limit=1")), { code: "SIGN_IN_REQUIRED", status: 401 });
  });

  it("fails closed when the owned messaging page is unavailable", async () => {
    const session = { subjectId: "uno-1" };
    const assist = createMessageAssist({
      sessions: { requireSession: async () => session },
      readOwnedMessagingTarget: async () => target,
      readOwnedMessagingPage: async () => null,
      readMessagingConversation: async () => conversation("Can you confirm the node status?"),
    });
    await assert.rejects(assist.batch({}, new URLSearchParams("page=1&limit=1")), { code: "MESSAGING_PAGE_UNAVAILABLE", status: 502 });
  });
});
