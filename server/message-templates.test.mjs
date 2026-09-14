import assert from "node:assert/strict";
import test from "node:test";
import {
  STARTER_MESSAGE_TEMPLATES,
  clearMessageDraft,
  listMessageTemplates,
  readMessageDraft,
  removeMessageTemplate,
  renderMessageTemplate,
  saveMessageTemplate,
  writeMessageDraft,
} from "../src/lib/message-templates.ts";

function storage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

test("starter templates render only allowlisted license context", () => {
  const rendered = renderMessageTemplate(STARTER_MESSAGE_TEMPLATES[0].body, {
    alias: "Node A",
    licenseId: "license-1",
    leaseEnd: "Jun 22, 2028",
  });
  assert.match(rendered, /Node A/);
  assert.match(rendered, /license-1/);
  assert.match(rendered, /Jun 22, 2028/);
  assert.equal(renderMessageTemplate("{{unknown}} {{alias}}", { alias: "A", licenseId: "B", leaseEnd: "C" }), "{{unknown}} A");
});

test("custom templates are bounded, account-scoped, and removable", () => {
  const source = storage();
  const template = saveMessageTemplate("wallet-a", "  Check-in  ", "  Please check {{alias}}.  ", source);
  assert.ok(template);
  assert.equal(template.name, "Check-in");
  assert.equal(listMessageTemplates("wallet-a", source).length, STARTER_MESSAGE_TEMPLATES.length + 1);
  assert.equal(listMessageTemplates("wallet-b", source).length, STARTER_MESSAGE_TEMPLATES.length);
  assert.equal(removeMessageTemplate("wallet-a", template.id, source), true);
  assert.equal(removeMessageTemplate("wallet-a", template.id, source), false);
  assert.equal(listMessageTemplates("wallet-a", source).length, STARTER_MESSAGE_TEMPLATES.length);
  assert.equal(saveMessageTemplate("wallet-a", "", "body", source), null);
  assert.equal(saveMessageTemplate("wallet-a", "bad", "x".repeat(5001), source), null);
});

test("drafts persist per wallet and license without becoming credentials", () => {
  const source = storage();
  assert.equal(writeMessageDraft("wallet-a", "license-1", "Draft text", source), true);
  assert.equal(readMessageDraft("wallet-a", "license-1", source), "Draft text");
  assert.equal(readMessageDraft("wallet-a", "license-2", source), "");
  assert.equal(readMessageDraft("wallet-b", "license-1", source), "");
  assert.equal(clearMessageDraft("wallet-a", "license-1", source), true);
  assert.equal(readMessageDraft("wallet-a", "license-1", source), "");
  assert.equal(writeMessageDraft("wallet-a", "license-1", "bad\u0000draft", source), false);
});
