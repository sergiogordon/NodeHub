import test from 'node:test';
import assert from 'node:assert/strict';
import { createBulkWritePacer } from './license-pass-operator-bulk-pacing.mjs';

test('durable reservations pace each write and defer after a 429 without retrying it', async () => {
  let clock = 0, next = 0, dispatches = 0;
  const paced = createBulkWritePacer({ now: () => clock,
    reserve: async at => { if (at < next) return false; next = at + 2000; return true; },
    defer: async until => { next = Math.max(next, until); }, sleep: async ms => { clock += ms; },
  });
  await paced(async () => { dispatches++; });
  await assert.rejects(paced(async () => { dispatches++; throw Object.assign(new Error('limited'), { status: 429, retryAfterMs: 5000 }); }));
  assert.equal(dispatches, 2);
  await paced(async () => { dispatches++; });
  assert.equal(clock, 8000);
  assert.equal(dispatches, 3);
});

test('pacing storage failures block later writes', async () => {
  let dispatched = 0;
  const paced = createBulkWritePacer({ now: () => 0, reserve: async () => true, defer: async () => { throw new Error(); }, sleep: async () => {} });
  await assert.rejects(paced(async () => { dispatched++; throw Object.assign(new Error(), { status: 429 }); }), /BULK_PACER_UNAVAILABLE/);
  await assert.rejects(paced(async () => { dispatched++; }), /BULK_PACER_UNAVAILABLE/);
  assert.equal(dispatched, 1);
});
