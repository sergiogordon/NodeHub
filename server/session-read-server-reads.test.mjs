import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

// A fresh copy of the module per test, so the once-per-document state starts clean.
async function loadCache() {
  const bundle = await build({ stdin: { contents: "export * from './src/lib/session-read-cache';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  return module.exports;
}

const summary = '/api/dashboard/summary';
const envelope = (account) => JSON.stringify({ version: 1, route: summary, state: 'ok', sources: [], data: { account } });

// The few DOM calls the cache makes: template lookup and readyState.
function fakeDocument({ streamed = {}, expected = [], readyState = 'complete' } = {}) {
  const templates = [
    ...expected.map(path => ({ attribute: 'data-nodehub-read-expected', path, text: '' })),
    ...Object.entries(streamed).map(([path, text]) => ({ attribute: 'data-nodehub-read', path, text })),
  ];
  const listeners = [];
  return {
    readyState,
    templates,
    querySelectorAll(selector) {
      const attribute = selector.match(/template\[([^\]]+)\]/)[1];
      return templates.filter(t => t.attribute === attribute).map(t => ({ getAttribute: () => t.path, content: { textContent: t.text }, textContent: t.text }));
    },
    addEventListener(_name, listener) { listeners.push(listener); },
    finish() { this.readyState = 'interactive'; for (const listener of listeners.splice(0)) listener(); },
  };
}

function withGlobals(t, doc, fetchImpl) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  globalThis.document = doc;
  globalThis.fetch = fetchImpl;
  t.after(() => { globalThis.fetch = original.fetch; if (original.document === undefined) delete globalThis.document; else globalThis.document = original.document; });
}

test('the first read of a streamed route uses the server body, once', async t => {
  const cache = await loadCache();
  let calls = 0;
  withGlobals(t, fakeDocument({ streamed: { [summary]: envelope('server') } }), async () => { calls++; return new Response(envelope('network')); });
  cache.setSessionReadScope('account-a');
  assert.equal((await (await cache.sessionReadFetch(summary)).json()).data.account, 'server');
  assert.equal(calls, 0);
  cache.clearSessionReads();
  assert.equal((await (await cache.sessionReadFetch(summary)).json()).data.account, 'network');
  assert.equal(calls, 1);
});

test('an empty streamed marker reads from the network straight away', async t => {
  const cache = await loadCache();
  let calls = 0;
  withGlobals(t, fakeDocument({ streamed: { [summary]: '' }, expected: [summary], readyState: 'loading' }), async () => { calls++; return new Response(envelope('network')); });
  cache.setSessionReadScope('account-a');
  assert.equal((await (await cache.sessionReadFetch(summary)).json()).data.account, 'network');
  assert.equal(calls, 1);
});

test('an expected read waits for the document to finish streaming', async t => {
  const cache = await loadCache();
  let calls = 0;
  const doc = fakeDocument({ expected: [summary], readyState: 'loading' });
  withGlobals(t, doc, async () => { calls++; return new Response(envelope('network')); });
  cache.setSessionReadScope('account-a');
  const pending = cache.sessionReadFetch(summary);
  doc.templates.push({ attribute: 'data-nodehub-read', path: summary, text: envelope('late') });
  doc.finish();
  assert.equal((await (await pending).json()).data.account, 'late');
  assert.equal(calls, 0);
});

test('a later session never sees the first session\'s server reads', async t => {
  const cache = await loadCache();
  withGlobals(t, fakeDocument({ streamed: { [summary]: envelope('server') } }), async () => new Response(envelope('network')));
  cache.setSessionReadScope('account-a');
  cache.setSessionReadScope('account-b');
  assert.equal((await (await cache.sessionReadFetch(summary)).json()).data.account, 'network');
});

test('routes outside the server-read allowlist never come from the document', async t => {
  const cache = await loadCache();
  const path = '/api/account/status';
  withGlobals(t, fakeDocument({ streamed: { [path]: 'planted' } }), async () => Response.json({ version: 1, route: path, state: 'ok', sources: [], data: { from: 'network' } }));
  cache.setSessionReadScope('account-a');
  assert.equal((await (await cache.sessionReadFetch(path)).json()).data.from, 'network');
});
