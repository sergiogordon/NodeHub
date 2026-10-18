import assert from "node:assert/strict";
import test from "node:test";
import { D1_MAX_BOUND_PARAMS } from "./d1-bound-params.mjs";
import {
  createD1GrokBroadcastStore,
  GROK_AUDIENCE_MEMBER_INSERT_CHUNK,
  GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT,
  grokAudienceSegmentBatchCallCount,
  grokAudienceSegmentBatchStatementCount,
} from "./d1-grok-broadcast-store.mjs";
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

test("independent adapters claim disjoint recipients and terminalize each recipient once", async t => {
  const { db, store } = await harness(t);
  const restarted = createD1GrokBroadcastStore({ db, now: () => Date.parse(AT) });
  await addDraft(store, DRAFT, ["lic-1", "lic-2", "lic-3"]);
  const claims = await Promise.all([
    store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 2 }),
    restarted.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 2 }),
  ]);
  assert.deepEqual(claims.flat().map(row => row.licenseId).sort(), ["lic-1", "lic-2", "lic-3"]);
  assert.deepEqual(await restarted.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 1 }), []);
  const transitions = await Promise.all([
    store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-1", state: "sent", messageId: "message-1" }),
    restarted.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-1", state: "sent", messageId: "message-1" }),
  ]);
  assert.deepEqual(transitions, [true, false], "only the successful CAS may trigger a contact callback");
  const status = await restarted.status({ tenantId: TENANT, draftId: DRAFT });
  assert.equal(status.sent, 1);
  assert.equal(status.pending, 2);
});

test("a late preview failure cannot replace a canonical confirmation or an uncertain send", async t => {
  const { db, store } = await harness(t);
  await addDraft(store, DRAFT, ["lic-1", "lic-2"]);
  await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 2 });
  for (const licenseId of ["lic-1", "lic-2"]) {
    await store.saveRecipientConfirmation({ tenantId: TENANT, draftId: DRAFT, licenseId, confirmationId: CONFIRMATION });
  }
  await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-2", state: "unconfirmed", confirmationId: CONFIRMATION });
  for (const licenseId of ["lic-1", "lic-2"]) {
    assert.equal(await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId, state: "failed", errorCode: "LATE_PREVIEW_FAILURE" }), false);
    assert.equal(await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId, state: "unconfirmed", confirmationId: "z".repeat(43) }), false);
    assert.equal(await store.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId, state: "sent", confirmationId: "z".repeat(43), messageId: "foreign-confirmation" }), false);
  }
  const rows = (await db.prepare("SELECT license_id, state, confirmation_id FROM grok_broadcast_recipients ORDER BY license_id").all()).results;
  assert.deepEqual(rows.map(row => ({ ...row })), [
    { license_id: "lic-1", state: "sending", confirmation_id: CONFIRMATION },
    { license_id: "lic-2", state: "unconfirmed", confirmation_id: CONFIRMATION },
  ]);
  const status = await store.status({ tenantId: TENANT, draftId: DRAFT });
  assert.equal(status.failed, 0);
  assert.equal(status.pending, 2);
});

test("reconciliation waits for unsaved claims to become stale and always includes saved confirmations", async t => {
  const { db, store } = await harness(t);
  await addDraft(store, DRAFT, ["lic-1", "lic-2", "lic-3"]);
  await store.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 3 });
  await store.saveRecipientConfirmation({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-2", confirmationId: CONFIRMATION });
  await db.prepare("UPDATE grok_broadcast_recipients SET updated_at = ? WHERE license_id = 'lic-3'")
    .bind(new Date(Date.parse(AT) - 300001).toISOString()).run();
  const rows = await store.listRecipientsForReconciliation({ tenantId: TENANT, draftId: DRAFT, limit: 3, staleBefore: Date.parse(AT) - 300000 });
  assert.deepEqual(rows.map(row => row.licenseId), ["lic-3", "lic-2"]);
  assert.deepEqual(await store.listRecipientsForReconciliation({ tenantId: `acct_${"b".repeat(32)}`, draftId: DRAFT, limit: 3, staleBefore: Date.parse(AT) }), []);
});

test("send approval survives an immediate restart and stale approval cannot reopen a completed draft", async t => {
  const { db, store } = await harness(t);
  await addDraft(store);
  await store.setDraftSendConfirmed({ tenantId: TENANT, draftId: DRAFT, autoSend: true });
  const restarted = createD1GrokBroadcastStore({ db, now: () => Date.parse(AT) });
  const approved = await restarted.getDraft({ tenantId: TENANT, draftId: DRAFT });
  assert.equal(approved.state, "sending");
  assert.equal(approved.sendConfirmed, true);
  assert.equal(approved.autoSend, true);
  assert.deepEqual(await restarted.listAutoSendDrafts({ tenantId: TENANT }), [DRAFT]);
  await restarted.claimPendingRecipients({ tenantId: TENANT, draftId: DRAFT, limit: 1 });
  await restarted.markRecipient({ tenantId: TENANT, draftId: DRAFT, licenseId: "lic-1", state: "sent", messageId: "message-1" });
  await restarted.setDraftState({ tenantId: TENANT, draftId: DRAFT, state: "completed" });
  assert.equal((await restarted.getDraft({ tenantId: TENANT, draftId: DRAFT })).autoSend, true);
  await restarted.setDraftSendConfirmed({ tenantId: TENANT, draftId: DRAFT, autoSend: false });
  const disabled = await restarted.getDraft({ tenantId: TENANT, draftId: DRAFT });
  assert.equal(disabled.state, "completed");
  assert.equal(disabled.autoSend, false, "completion must clear persisted auto-send without status repairing it");
  await store.setDraftSendConfirmed({ tenantId: TENANT, draftId: DRAFT, autoSend: true });
  await store.setDraftState({ tenantId: TENANT, draftId: DRAFT, state: "sending" });
  const completed = await restarted.getDraft({ tenantId: TENANT, draftId: DRAFT });
  assert.equal(completed.state, "completed");
  assert.equal(completed.autoSend, false);
  assert.deepEqual(await restarted.listAutoSendDrafts({ tenantId: TENANT }), []);
});

function createParamCheckingDb(batches) {
  return {
    prepare(sql) {
      return {
        sql,
        bind(...params) {
          if (params.length > D1_MAX_BOUND_PARAMS) {
            throw new Error(`D1_ERROR: too many SQL variables at offset ${params.length}`);
          }
          return { sql, params };
        },
      };
    },
    async batch(statements) {
      for (const statement of statements) {
        if (statement.params.length > D1_MAX_BOUND_PARAMS) {
          throw new Error(`D1_ERROR: too many SQL variables at offset ${statement.params.length}`);
        }
      }
      batches.push(statements);
      return statements.map(() => ({ success: true }));
    },
  };
}

test("grok audience member chunk stays within D1 bound parameter limit", () => {
  assert.equal(GROK_AUDIENCE_MEMBER_INSERT_CHUNK, 20);
  assert.equal(GROK_AUDIENCE_MEMBER_INSERT_CHUNK * 5, D1_MAX_BOUND_PARAMS);
});

test("grokAudienceSegmentBatchCallCount splits large audiences across multiple batches", () => {
  assert.equal(grokAudienceSegmentBatchStatementCount(3500), 2 + Math.ceil(3500 / 20));
  assert.ok(grokAudienceSegmentBatchCallCount(3500) > 1);
});

test("replaceAudienceBundle keeps each statement and batch within D1 limits for 3500 members", async () => {
  const batches = [];
  const db = createParamCheckingDb(batches);
  const store = createD1GrokBroadcastStore({ db, now: () => Date.parse("2026-10-15T12:00:00.000Z") });
  const members = Array.from({ length: 3500 }, (_, index) => ({ licenseId: `lic-${index}`, alias: null }));

  await store.replaceAudienceBundle({
    tenantId: TENANT,
    segments: {
      all_eligible_ulos: {
        boundLeasedLicenses: 3338,
        checkedLicenses: 3338,
        eligibleRecipients: 3500,
        eligibleUlos: 3200,
      },
    },
    members: { all_eligible_ulos: members },
  });

  assert.equal(batches.length, grokAudienceSegmentBatchCallCount(3500));
  for (const batch of batches) {
    assert.ok(batch.length <= GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT);
    for (const statement of batch) {
      assert.ok(statement.params.length <= D1_MAX_BOUND_PARAMS);
    }
  }
  const insertCount = batches.flat().filter(statement => statement.sql.includes("INSERT OR REPLACE INTO grok_broadcast_audience_members")).length;
  assert.equal(insertCount, Math.ceil(3500 / GROK_AUDIENCE_MEMBER_INSERT_CHUNK));
});
