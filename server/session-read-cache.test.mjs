import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const bundle = await build({ stdin: { contents: "export * from './src/lib/session-read-cache';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const module = {exports:{}};
new Function('require','module','exports',bundle.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
const {setSessionReadScope, sessionReadFetch, clearSessionReads, warmWorkspaceReads, WORKSPACE_READS, COMMUNITY_READ} = module.exports;
const path = '/api/account/status';
const response = (value, state = 'ok') => Response.json({version:1, route:path, state, sources:[], data:value});

test('sign-in warming and navigation share one read; one consumer abort does not cancel others', async t => {
  const original = globalThis.fetch;
  t.after(() => {setSessionReadScope(null); globalThis.fetch = original;});
  let resolve, calls = 0, underlying;
  globalThis.fetch = async (_path, init) => {calls++; underlying = init.signal; return new Promise(r => {resolve = r;});};
  setSessionReadScope('account-a');
  const controller = new AbortController();
  const first = sessionReadFetch(path, {signal:controller.signal});
  const second = sessionReadFetch(path);
  controller.abort();
  await assert.rejects(first, {name:'AbortError'});
  assert.equal(underlying.aborted, false);
  resolve(response({account:'a'}));
  assert.deepEqual((await (await second).json()).data, {account:'a'});
  assert.deepEqual((await (await sessionReadFetch(path)).json()).data, {account:'a'});
  assert.equal(calls,1);
});

test('scope changes reject late old-account responses even when fetch ignores abort', async t => {
  const original = globalThis.fetch;
  t.after(() => {setSessionReadScope(null); globalThis.fetch = original;});
  let resolve;
  globalThis.fetch = () => new Promise(r => {resolve=r;});
  setSessionReadScope('account-a');
  const old = sessionReadFetch(path);
  setSessionReadScope('account-b');
  resolve(response({account:'a'}));
  await assert.rejects(old, {name:'AbortError'});
  globalThis.fetch = async () => response({account:'b'});
  assert.equal((await (await sessionReadFetch(path)).json()).data.account, 'b');
});

test('commands invalidate cached reads; errors and partial results are never cached', async t => {
  const original = globalThis.fetch;
  t.after(() => {setSessionReadScope(null); globalThis.fetch = original;});
  let calls=0;
  globalThis.fetch = async (_p, init) => {calls++; return response({calls}, init?.method === 'POST' ? 'ok' : 'partial');};
  setSessionReadScope('partial');
  await sessionReadFetch(path); await sessionReadFetch(path); assert.equal(calls,2);
  globalThis.fetch = async () => {calls++; return response({calls});};
  await sessionReadFetch(path); await sessionReadFetch(path); assert.equal(calls,3);
  await sessionReadFetch('/api/settings', {method:'POST'});
  await sessionReadFetch(path); assert.equal(calls,5);
  clearSessionReads(); await sessionReadFetch(path); assert.equal(calls,6);
});

test('startup covers workspace entry reads with two-request concurrency and no commands', async t => {
  const original = globalThis.fetch;
  t.after(() => {setSessionReadScope(null); globalThis.fetch = original;});
  let active=0, peak=0; const seen=[];
  globalThis.fetch = async (url, init) => {
    assert.equal(init.method ?? 'GET','GET'); seen.push(url); active++; peak=Math.max(peak,active);
    await new Promise(resolve => setTimeout(resolve,2)); active--;
    return response({});
  };
  setSessionReadScope('warm');
  await warmWorkspaceReads(new AbortController().signal, () => assert.fail('unexpected 401'), true);
  assert.deepEqual(new Set(seen), new Set([...WORKSPACE_READS, COMMUNITY_READ]));
  assert.equal(peak,2);
});
