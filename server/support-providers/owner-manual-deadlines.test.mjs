import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIResponsesProvider } from './owner-manual-openai-responses.mjs';
import { ownerBetaSafeFetch } from '../owner-beta-safe-fetch.mjs';

const packet = { policies: [], transcript: [], evidence: [], examples: [] };
const output = { replyNeeded: true, intent: 'support', issueSummary: 'Support', customerDraft: 'Thanks for the update.\n\nRegards', escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: [], claimSupport: [], toneCheck: { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false } };
const completed = () => Response.json({ status: 'completed', usage: { input_tokens: 100, output_tokens: 100 }, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }] });

test('each mandatory phase has its own bounded deadline; a 20s draft cannot starve a 20s tone review', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phases = [], signals = [];
  const provider = createOpenAIResponsesProvider({ apiKey: 'synthetic', fetchImpl: ownerBetaSafeFetch(async (url, options) => {
    if (url.endsWith('/input_tokens')) return Response.json({ input_tokens: 100 });
    phases.push(JSON.parse(JSON.parse(options.body).input).phase); signals.push(options.signal);
    t.mock.timers.tick(20000);
    options.signal.throwIfAborted();
    return completed();
  }) });
  const result = await provider.generate(packet);
  assert.equal(result.draft, output.customerDraft);
  assert.deepEqual(phases, ['draft', 'tone_review']);
  assert.notEqual(signals[0], signals[1]);
  assert.equal(result.usage.calls.length, 2);
});

for (const failingStage of ['count', 'generation', 'body']) test(`tone ${failingStage} failure remains closed and records a safe stage`, async () => {
  let generations = 0, counts = 0;
  const provider = createOpenAIResponsesProvider({ apiKey: 'synthetic', fetchImpl: ownerBetaSafeFetch(async url => {
    if (url.endsWith('/input_tokens')) {
      if (++counts === 2 && failingStage === 'count') throw new Error('PRIVATE_TRANSPORT_SECRET');
      return Response.json({ input_tokens: 100 });
    }
    if (++generations === 2 && failingStage === 'generation') throw new Error('PRIVATE_TRANSPORT_SECRET');
    if (generations === 2 && failingStage === 'body') return { ok: true, json: async () => { throw new SyntaxError('PRIVATE_RESPONSE'); } };
    return completed();
  }) });
  const result = await provider.generate(packet);
  assert.equal(result.draft, null); assert.equal(result.errorCode, 'MODEL_UNAVAILABLE');
  const expected = { count: 'TOKEN_COUNT_REQUEST_FAILED', generation: 'GENERATION_REQUEST_FAILED', body: 'GENERATION_RESPONSE_INVALID' }[failingStage];
  assert.equal(result.usage.calls[1].validationFailure, expected);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.equal(counts, 2); assert.equal(generations, failingStage === 'count' ? 1 : 2);
});

test('redacted abort at tone deadline remains MODEL_TIMEOUT with no initial-draft fallback or retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let generations = 0;
  const provider = createOpenAIResponsesProvider({ apiKey: 'synthetic', fetchImpl: ownerBetaSafeFetch(async (url, options) => {
    if (url.endsWith('/input_tokens')) return Response.json({ input_tokens: 100 });
    if (++generations === 2) { t.mock.timers.tick(30000); options.signal.throwIfAborted(); }
    return completed();
  }) });
  const result = await provider.generate(packet);
  assert.equal(result.errorCode, 'MODEL_TIMEOUT'); assert.equal(result.draft, null);
  assert.equal(result.usage.calls[1].validationFailure, 'GENERATION_TIMEOUT');
  assert.equal(generations, 2);
});

for (const phase of ['draft', 'tone_review']) test(`late ${phase} body cannot complete after its deadline even when transport ignores abort`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let generations = 0;
  const provider = createOpenAIResponsesProvider({ apiKey: 'synthetic', fetchImpl: async (url, options) => {
    if (url.endsWith('/input_tokens')) return Response.json({ input_tokens: 100 });
    generations++;
    const current = JSON.parse(JSON.parse(options.body).input).phase;
    return { ok: true, json: async () => { if (current === phase) t.mock.timers.tick(30000); return completed().json(); } };
  } });
  const result = await provider.generate(packet);
  assert.equal(result.errorCode, 'MODEL_TIMEOUT'); assert.equal(result.draft, null);
  assert.equal(result.usage.calls.at(-1).validationFailure, 'GENERATION_TIMEOUT');
  assert.equal(generations, phase === 'draft' ? 1 : 2);
});
