/** Queued reply drafts through the action ledger, with a stand-in for the ULO queue. */
import assert from "node:assert/strict";
import test from "node:test";
import { createAgentContexts } from "./agent/contexts.mjs";
import { agentConfigFromEnv, AGENT_MODELS } from "./agent/config.mjs";
import { createAgentService } from "./agent/service.mjs";
import { createMemoryAgentStore } from "./agent/store.mjs";
import { normalizeMessageBody } from "./license-messaging.mjs";
import { polishUloReplyDraft } from "./ulo-reply-style.mjs";

const accountId = `acct_${"q".repeat(40)}`, subjectId = "owner-subject", sessionId = "wrun_queue_one";

async function harness({ decide, queueState = "pending" } = {}) {
  const session = { tenantId: accountId, subjectId };
  const calls = [];
  const queue = [{ queueId: "queue-one", licenseId: "license-one", inboundPreview: "Is my node fine?", draftBody: "Your node looks fine today.", createdAt: "2026-11-21T10:00:00Z" }];
  const service = createAgentService({
    config: agentConfigFromEnv({ NODEHUB_AGENT_ENABLED: "1", NODEHUB_AGENT_WRITES: "1", NODEHUB_AGENT_TENANT_IDS: accountId }),
    store: createMemoryAgentStore(), contexts: createAgentContexts(), origin: "http://localhost:8787",
    sessions: { requireSession: async () => session, requireTenantSession: async () => session, assertCurrentSession() {} },
    authorizeAccount() {}, assertTenantOwner() {}, readRoute: async () => ({ status: 404, body: null }),
    messagingFor: () => ({ read: async () => ({ data: { alias: "Node one" } }) }),
    uloReply: {
      listPendingForOwner: async input => { assert.equal(input.tenantId, accountId); return queue; },
      queueState: async () => queueState,
      decide: async input => { calls.push(input); await input.ownerApproval.assertCurrent(); return decide ? decide(input) : { state: input.decision === "reject" ? "rejected" : "sent" }; },
    },
    polishDraft: polishUloReplyDraft, normalizeMessageBody, verifyService: async () => {},
  });
  await service.bindConversation({ accountId, subjectId }, { sessionId, title: "Queue" });
  const tool = (name, input = {}) => service.callTool("Bearer x", { accountId, subjectId, sessionId, tool: name, input });
  const prepare = async input => { const { actionId, digest, summary } = await tool("prepare_queue_reply", input); return { actionId, digest, summary }; };
  return { service, calls, tool, prepare, approve: action => service.decideAction({}, action.actionId, { decision: "approve", digest: action.digest }) };
}

test("a queued draft is listed, and sent as exactly the approved text", async () => {
  const h = await harness();
  const { drafts } = await h.tool("list_reply_queue");
  assert.deepEqual(drafts[0].inbound, { untrustedText: "Is my node fine?" });
  const action = await h.prepare({ queueId: "queue-one", decision: "send" });
  assert.match(action.summary, /Node one/);
  await assert.rejects(h.tool("execute_action", action), { code: "AGENT_APPROVAL_REQUIRED" });
  const card = await h.approve(action);
  assert.equal((await h.tool("execute_action", action)).state, "verified");
  assert.equal((await h.tool("execute_action", action)).state, "verified");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].decision, "edit", "always the shown text, never whatever the row holds by then");
  assert.equal(h.calls[0].body, card.body);
  assert.equal(h.calls[0].hmacAuthorized, undefined, "never through the signed automation bypass");
});

test("changed text and rejection go through the same approval", async () => {
  const h = await harness();
  const edit = await h.prepare({ queueId: "queue-one", decision: "send", body: "Your node is online. Thanks for checking." });
  await h.approve(edit);
  assert.equal((await h.tool("execute_action", edit)).state, "verified");
  assert.equal(h.calls.at(-1).body, polishUloReplyDraft("Your node is online. Thanks for checking."));
  const reject = await h.prepare({ queueId: "queue-one", decision: "reject" });
  assert.match(reject.summary, /Reject/);
  await h.approve(reject);
  assert.match((await h.tool("execute_action", reject)).meaning, /Nothing was sent/);
  assert.equal(h.calls.at(-1).decision, "reject");
  await assert.rejects(h.prepare({ queueId: "missing", decision: "send" }), { code: "ULO_REPLY_QUEUE_NOT_FOUND" });
  await assert.rejects(h.prepare({ queueId: "queue-one", decision: "delete" }), { code: "AGENT_INPUT_INVALID" });
});

test("an uncertain queue send is never reported as not sent, or tried again", async () => {
  for (const [label, options, expected] of [
    ["unconfirmed result", { decide: () => ({ state: "unconfirmed" }) }, "unconfirmed"],
    ["error while sending", { decide: () => { throw Object.assign(new Error("x"), { code: "PROVIDER_TIMEOUT" }); }, queueState: "sending" }, "unconfirmed"],
    ["refused before sending", { decide: () => { throw Object.assign(new Error("x"), { code: "ULO_REPLY_SUPERSEDED" }); }, queueState: "pending" }, "failed"],
  ]) {
    const h = await harness(options);
    const action = await h.prepare({ queueId: "queue-one", decision: "send" });
    await h.approve(action);
    assert.equal((await h.tool("execute_action", action)).state, expected, label);
    assert.equal((await h.tool("execute_action", action)).state, expected, label);
    assert.equal(h.calls.length, 1, label);
  }
});

test("configuration fails closed", () => {
  const off = agentConfigFromEnv({});
  assert.deepEqual([off.enabled, off.writes, off.tenants.size, off.url, off.oidc, off.devToken], [false, false, 0, null, null, null]);
  const bad = agentConfigFromEnv({ NODEHUB_AGENT_ENABLED: "true", NODEHUB_AGENT_WRITES: "yes", NODEHUB_AGENT_TENANT_IDS: "*, acct_short, ../x", NODEHUB_AGENT_URL: "http://agent.example", NODEHUB_AGENT_OIDC_TEAM: "a b", NODEHUB_AGENT_DEV_TOKEN: "short" });
  assert.deepEqual([bad.enabled, bad.writes, bad.tenants.size, bad.url, bad.oidc, bad.devToken], [false, false, 0, null, null, null]);
  for (const url of ["https://u:p@agent.example", "https://agent.example/path", "https://agent.example/?x=1", "ftp://agent.example", ""]) assert.equal(agentConfigFromEnv({ NODEHUB_AGENT_URL: url }).url, null, url);
  assert.equal(agentConfigFromEnv({ NODEHUB_AGENT_URL: "https://agent.example" }).url, "https://agent.example");
  assert.equal(agentConfigFromEnv({ NODEHUB_AGENT_OWNER_MONTHLY_USD: "nonsense" }).monthlyUsd, 0);
  assert.equal(new Set(AGENT_MODELS.map(model => model.id)).size, AGENT_MODELS.length);
});
