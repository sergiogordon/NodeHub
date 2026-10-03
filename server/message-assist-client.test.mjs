import assert from "node:assert/strict";
import test from "node:test";
import { getLicenseMessageAssist } from "../src/lib/bff-client.ts";
import { buildMessageAssist } from "./message-assist.mjs";

const target = { licenseId: "fixture-license", leaseId: "fixture-lease", conversationId: "fixture-thread", alias: "Fixture operator", eligibility: { isEligible: true }, status: { flagged: true } };
const item = buildMessageAssist({ target, source: "synthetic-fixture", conversation: { messages: [{ id: "inbound", body: "Can you confirm uptime?", sentAt: "2026-10-01T10:00:00.000Z", isMine: false }] } });
const response = data => async () => Response.json({ version: 1, route: "/api/licenses/messaging/assist/draft", state: "ok", sources: [], data });

test("client accepts reviewed flagged assistance and binds the selected same-origin read", async () => {
  let called;
  const result = await getLicenseMessageAssist(target.licenseId, 1, async (url, options) => { called = { url, options }; return response(item)(); }, undefined, target.conversationId);
  assert.equal(result.data.state, "hold");
  assert.equal(result.data.risk, "review");
  assert.ok(result.data.draft);
  assert.match(called.url, /conversationId=fixture-thread/);
  assert.equal(called.options.method ?? "GET", "GET");
  assert.equal(called.options.credentials, "same-origin");
  assert.equal(called.options.headers.authorization, undefined);
});

test("client rejects inconsistent drafts, identity, body and bounded context", async () => {
  for (const change of [
    { licenseId: "foreign" }, { engine: "external-model" }, { state: "ready", draft: null },
    { reasonCode: "SENSITIVE_CREDENTIAL_REQUEST" }, { intent: "sensitive_request" }, { risk: "assist" },
    { state: "no_action" }, { state: "unavailable" }, { draft: "bad\u0000draft" }, { draft: "x".repeat(5001) },
    { context: { ...item.context, consideredMessageCount: 9 } },
    { context: { ...item.context, consideredMessageCount: 2 } },
    { context: { ...item.context, returnedMessageCount: 101 } },
  ]) await assert.rejects(getLicenseMessageAssist(target.licenseId, 1, response({ ...item, ...change })), { code: "MESSAGE_ASSIST_RESULT_INVALID" });
});

test("client accepts no-draft review and no-action states and propagates auth denial", async () => {
  for (const change of [{ state: "no_action", draft: null }, { state: "hold", reasonCode: "MESSAGE_ORDER_AMBIGUOUS", draft: null }]) {
    assert.equal((await getLicenseMessageAssist(target.licenseId, 1, response({ ...item, ...change }))).data.draft, null);
  }
  await assert.rejects(getLicenseMessageAssist(target.licenseId, 1, async () => Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401 })), { status: 401 });
});
