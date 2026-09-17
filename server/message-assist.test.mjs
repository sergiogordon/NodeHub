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
  it("classifies common ULO intents and holds sensitive requests", () => {
    assert.equal(classifyUloMessage("Can you confirm the node uptime? ").intent, "uptime_status");
    assert.equal(classifyUloMessage("There is a maintenance window tomorrow").intent, "maintenance");
    assert.equal(classifyUloMessage("The latest reward allocation looks different").intent, "rewards");
    assert.equal(classifyUloMessage("Please approve the lease renewal").reasonCode, "ACCOUNT_CHANGE_REQUEST");
    assert.equal(classifyUloMessage("Please send your private key").reasonCode, "SENSITIVE_CREDENTIAL_REQUEST");
  });

  it("prepares a source-backed uptime draft without inventing a reward amount", () => {
    const result = buildMessageAssist({ target, conversation: conversation("Can you confirm the current uptime and status?"), subjectId: "uno-1", now: () => Date.parse("2026-09-13T12:00:00.000Z") });
    assert.equal(result.state, "ready");
    assert.equal(result.intent, "uptime_status");
    assert.match(result.draft, /97\.00%/);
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
    assert.match(result.draft, /does not include a verified per-license reward amount/);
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
    assert.match(result.draft, /does not include a verified per-license reward amount/);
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
    const assist = createMessageAssist({
      sessions: { requireSession: async () => ({ subjectId: "uno-1" }) },
      readOwnedMessagingTarget: async () => target,
      readOwnedMessagingPage: async () => null,
      readMessagingConversation: async () => conversation("Can you confirm the node status?"),
    });
    await assert.rejects(assist.batch({}, new URLSearchParams("page=1&limit=1")), { code: "MESSAGING_PAGE_UNAVAILABLE", status: 502 });
  });
});
