import assert from "node:assert/strict";
import test from "node:test";
import { createD1GrokBroadcastStore } from "./d1-grok-broadcast-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const TENANT = `acct_${"a".repeat(32)}`;
const AT = "2026-10-15T12:00:00.000Z";
const DRAFT = "d".repeat(43);
const CONFIRMATION = "c".repeat(43);

async function harness(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec(readMigrationSql());
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'pilot', ?, ?)")
    .bind(TENANT, "subject-grok", `0x${"a".repeat(40)}`, AT, AT).run();
  return { db, store: createD1GrokBroadcastStore({ db, now: () => Date.parse(AT) }) };
}

async function addDraft(store, draftId = DRAFT, recipients = ["lic-1"]) {
  return store.insertDraft({
    tenantId: TENANT, draftId, audience: "all_eligible_ulos", body: "Approved preview body",
    recipients: recipients.map(licenseId => ({ licenseId })), lintIssues: [],
  });
}

test("draft and all recipient rows are inserted atomically", async t => {
  const { db, store } = await harness(t);
  await db.exec(`CREATE TRIGGER reject_second_grok_recipient BEFORE INSERT ON grok_broadcast_recipients
    WHEN NEW.license_id = 'lic-2' BEGIN SELECT RAISE(ABORT, 'synthetic recipient insert failure'); END;`);
  await assert.rejects(addDraft(store, DRAFT, ["lic-1", "lic-2"]), /synthetic recipient insert failure/);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?").bind(TENANT, DRAFT).first()).count, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ?").bind(TENANT, DRAFT).first()).count, 0);
});

test("recipient claims retain one confirmation id and reconcile uncertain outcomes", async t => {
  const { store, db } = await harness(t);
  await addDraft(store, DRAFT, ["lic-1", "lic-2", "lic-3"]);
  await store.setDraftState({ tenantId: TENANT, draftId: DRAFT, state: "sending" });

  const [first] = await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 1 });
  assert.equal(first.licenseId, "lic-1");
  assert.equal(await store.saveRecipientConfirmation({ tenantId: TENANT, draftId: DRAFT, licenseId: first.licenseId, confirmationId: CONFIRMATION }), CONFIRMATION);
  assert.equal(await store.saveRecipientConfirmation({ tenantId: TENANT, draftId: DRAFT, licenseId: first.licenseId, confirmationId: "z".repeat(43) }), CONFIRMATION);
  assert.equal(await store.releaseRecipientClaim({ tenantId: TENANT, draftId: DRAFT, licenseId: first.licenseId }), false, "a saved confirmation must never be reset to pending");
  await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: first.licenseId, state: "unconfirmed", confirmationId: CONFIRMATION, errorCode: "SEND_READBACK_UNAVAILABLE" });

  const [preview] = await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 1 });
  assert.equal(preview.licenseId, "lic-2");
  assert.equal(await store.releaseRecipientClaim({ tenantId: TENANT, draftId: DRAFT, licenseId: preview.licenseId }), true, "a preview rate limit can release an unconfirmed claim");
  assert.equal(await store.releaseRecipientClaim({ tenantId: TENANT, draftId: DRAFT, licenseId: preview.licenseId }), false);
  assert.equal((await db.prepare("SELECT state FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND license_id = ?").bind(TENANT, DRAFT, preview.licenseId).first()).state, "pending");

  const remaining = await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 2 });
  assert.deepEqual(remaining.map(row => row.licenseId), ["lic-2", "lic-3"]);
  await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-2", state: "sent", messageId: "message-2" });
  await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-3", state: "failed", errorCode: "PREVIEW_REJECTED" });
  const uncertain = await store.status({ tenantId: TENANT, draftId: DRAFT });
  assert.deepEqual({ sent: uncertain.sent, failed: uncertain.failed, pending: uncertain.pending, unconfirmed: uncertain.unconfirmed, state: uncertain.state }, {
    sent: 1, failed: 1, pending: 1, unconfirmed: 1, state: "sending",
  });

  await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: first.licenseId, state: "sent", messageId: "reconciled-message", confirmationId: CONFIRMATION });
  const settled = await store.status({ tenantId: TENANT, draftId: DRAFT });
  assert.deepEqual({ sent: settled.sent, failed: settled.failed, pending: settled.pending, unconfirmed: settled.unconfirmed, state: settled.state }, {
    sent: 2, failed: 1, pending: 0, unconfirmed: 0, state: "completed",
  });

  // Simulate a prior two-statement update that changed a recipient but stopped
  // before its draft counter write; status repairs the stored aggregate.
  await db.prepare("UPDATE grok_broadcast_drafts SET state = 'sending', sent_count = 0, failed_count = 0, pending_count = 3 WHERE tenant_id = ? AND draft_id = ?").bind(TENANT, DRAFT).run();
  const repaired = await store.status({ tenantId: TENANT, draftId: DRAFT });
  assert.deepEqual({ sent: repaired.sent, failed: repaired.failed, pending: repaired.pending, state: repaired.state }, {
    sent: 2, failed: 1, pending: 0, state: "completed",
  });
  const row = await db.prepare("SELECT state, confirmation_id FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND license_id = 'lic-1'").bind(TENANT, DRAFT).first();
  assert.equal(row.state, "sent");
  assert.equal(row.confirmation_id, CONFIRMATION);
});

test("recipient state and draft counters roll back together on an interrupted update", async t => {
  const { db, store } = await harness(t);
  await addDraft(store);
  await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 1 });
  await db.exec(`CREATE TRIGGER reject_grok_counter_update BEFORE UPDATE OF sent_count ON grok_broadcast_drafts
    WHEN OLD.draft_id = '${DRAFT}' BEGIN SELECT RAISE(ABORT, 'synthetic counter failure'); END;`);

  await assert.rejects(store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-1", state: "sent", messageId: "message-1" }), /synthetic counter failure/);
  const recipient = await db.prepare("SELECT state FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND license_id = 'lic-1'").bind(TENANT, DRAFT).first();
  const draft = await db.prepare("SELECT sent_count, failed_count, pending_count FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?").bind(TENANT, DRAFT).first();
  assert.equal(recipient.state, "sending");
  assert.deepEqual({ ...draft }, { sent_count: 0, failed_count: 0, pending_count: 1 });
});
