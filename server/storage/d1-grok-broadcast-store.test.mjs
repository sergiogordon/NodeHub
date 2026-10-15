import assert from "node:assert/strict";
import test from "node:test";
import {
  createD1GrokBroadcastStore,
  grokAudienceSegmentBatchStatementCount,
  GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT,
} from "./d1-grok-broadcast-store.mjs";

const TENANT = "acct_" + "a".repeat(32);

test("grokAudienceSegmentBatchStatementCount keeps 3500 members under the statement limit", () => {
  const count = grokAudienceSegmentBatchStatementCount(3500);
  assert.ok(count <= GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT, `expected <= ${GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT}, got ${count}`);
});

test("replaceAudienceBundle batches one segment in a single db.batch under the limit", async () => {
  const batches = [];
  const db = {
    prepare(sql) {
      return {
        sql,
        bind(...params) {
          return { sql, params };
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      return statements.map(() => ({ success: true }));
    },
  };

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

  assert.equal(batches.length, 1);
  assert.ok(batches[0].length <= GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT);
  const insertStatements = batches[0].filter(statement => statement.sql.includes("INSERT OR REPLACE INTO grok_broadcast_audience_members"));
  assert.ok(insertStatements.length >= 40);
  const scanBind = batches[0].find(statement => statement.sql.includes("grok_broadcast_audience_scans"))?.params;
  assert.equal(scanBind[3], 3338);
  assert.equal(scanBind[4], 3338);
});
