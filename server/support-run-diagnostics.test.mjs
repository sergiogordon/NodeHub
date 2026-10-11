import test from "node:test";
import assert from "node:assert/strict";
import { supportRunDiagnostics, readSupportRunDiagnostics, supportToneIssues } from "../src/lib/support-run-diagnostics.ts";

test("owner tone warning uses honest false criteria and fixed labels only", () => {
  assert.deepEqual(supportToneIssues({ enthusiastic: false, sympathetic: false, naturalSpokenEnglish: false, personableCare: false, revised: false, secret: "PRIVATE" }), ["appropriate engagement", "understanding", "natural language", "personal care"]);
  assert.deepEqual(supportToneIssues({ enthusiastic: "PRIVATE", secret: false }), []);
  assert.deepEqual(supportToneIssues(null), []);
});

test("diagnostics emit only bounded closed categories, never arbitrary provenance or model text", () => {
  const diagnostic = { phase: "draft", validationFailure: "SOURCE_IDS_INVALID", responseStatus: "completed", incompleteReason: null, output: "SECRET RAW MODEL TEXT", token: "SECRET KEY" };
  assert.deepEqual(supportRunDiagnostics({ usage: { calls: [diagnostic] } }), [{ phase: "draft", validationFailure: "SOURCE_IDS_INVALID", responseStatus: "completed", incompleteReason: "none" }]);
  for (const field of ["phase", "validationFailure", "responseStatus", "incompleteReason"]) {
    const result = supportRunDiagnostics({ usage: { calls: [{ ...diagnostic, [field]: "SECRET KEY" }] } });
    assert.equal(result[0][field], "not recorded"); assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  assert.equal(supportRunDiagnostics({ usage: { calls: Array(100).fill(diagnostic) } }).length, 2);
  for (const value of [null, [], { usage: null }, { usage: { calls: {} } }]) assert.deepEqual(supportRunDiagnostics(value), []);
});

const stamp = "2026-10-02T10:00:00Z";
const selection = { licenseId: "license-one", conversationRef: "threadref-" + "a".repeat(40) };
const run = { runId: "run-one", scopeId: selection.conversationRef, ...selection, latestMessageId: "latest-one", unansweredMessageIds: ["latest-one"], availability: "unavailable", customerDraft: null, historyPartial: false, reviewReasons: [], deliveryPermission: "prohibited", summary: "Unavailable", reason: "MODEL_OUTPUT_INVALID", approvedAt: null, copiedAt: null, verifiedSentAt: null, createdAt: stamp, updatedAt: stamp, provenance: { usage: { calls: [{ phase: "draft", validationFailure: "SOURCE_IDS_INVALID", responseStatus: "completed", incompleteReason: null }] } } };
const response = data => Response.json({ version: 1, route: "/api/licenses/messaging/support-brain/runs/run-one", state: "ok", sources: [], data });
test("existing diagnostic lookup uses authenticated read only and discards the rest of the run", async () => {
  const calls = [];
  const result = await readSupportRunDiagnostics("run-one", selection, undefined, async (url, options) => {
    calls.push({ url, options }); return response(run);
  });
  assert.deepEqual(result, { runId: "run-one", calls: supportRunDiagnostics(run.provenance) });
  assert.equal(calls.length, 1); assert.match(calls[0].url, /support-brain\/runs\/run-one$/);
  assert.ok(!calls[0].options.method || calls[0].options.method === "GET");
  assert.equal(calls[0].options.credentials, "same-origin"); assert.equal(calls[0].options.body, undefined);
  for (const patch of [{ licenseId: "foreign" }, { conversationRef: "foreign" }, { runId: "other-run" }]) {
    await assert.rejects(readSupportRunDiagnostics("run-one", selection, undefined, async () => response({ ...run, ...patch })), /DIAGNOSTIC_SELECTION_MISMATCH/);
  }
});

// Known labels pass unchanged; an attacker-controlled suffix is not a label.
test("customer-text reason codes are a closed vocabulary and old runs remain honest", () => {
  const reasons = ["CREDENTIAL_REQUEST", "PROHIBITED_GUARANTEE", "UNSUPPORTED_TIMELINE", "OWNERSHIP_CLAIM", "SPENDING_ADVICE", "INTERNAL_INFORMATION", "URL_NOT_ALLOWED", "EMAIL_NOT_ALLOWED", "IDENTIFIER_REQUEST", "IDENTIFIER_MENTION"];
  for (const failure of ["CUSTOMER_TEXT_UNSAFE", ...reasons.map(reason => "CUSTOMER_TEXT_UNSAFE_" + reason)]) {
    const output = supportRunDiagnostics({ usage: { calls: [{ phase: "draft", validationFailure: failure, responseStatus: "completed", incompleteReason: null, rejectedText: "PRIVATE", matchedSpan: "PRIVATE" }] } });
    assert.equal(output[0].validationFailure, failure); assert.doesNotMatch(JSON.stringify(output), /PRIVATE/);
  }
  const output = supportRunDiagnostics({ usage: { calls: [{ validationFailure: "CUSTOMER_TEXT_UNSAFE_PRIVATE" }] } });
  assert.equal(output[0].validationFailure, "not recorded"); assert.doesNotMatch(JSON.stringify(output), /PRIVATE/);
});


test("phase failure diagnostics expose only new closed labels and never infer old missing receipts", () => {
  for (const validationFailure of ["TOKEN_COUNT_REQUEST_FAILED", "TOKEN_COUNT_RESPONSE_INVALID", "GENERATION_REQUEST_FAILED", "GENERATION_RESPONSE_INVALID", "TOKEN_COUNT_TIMEOUT", "GENERATION_TIMEOUT", "MODEL_OPERATION_FAILED"]) {
    assert.equal(supportRunDiagnostics({ usage: { calls: [{ phase: "tone_review", validationFailure }] } })[0].validationFailure, validationFailure);
  }
  assert.equal(supportRunDiagnostics({ usage: { calls: [{ phase: "tone_review" }] } })[0].validationFailure, "not recorded");
});
