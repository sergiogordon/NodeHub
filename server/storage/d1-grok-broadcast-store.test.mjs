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

const TENANT = "acct_" + "a".repeat(32);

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
