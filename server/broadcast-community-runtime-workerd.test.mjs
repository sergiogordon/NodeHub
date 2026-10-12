import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const surfaces = [
 ['broadcast-community-production-worker.mjs','OwnerCommunityApi',['generate']],
 ['broadcast-community-context-worker.mjs','OwnerCommunityContext',['claim','assertTicket','complete','fail']],
];
test('named private RPC exposes only the reviewed methods; workerd preserves deny envelopes and inactive safe error envelopes', { timeout: 60000 }, async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const productionWrapper = readFileSync(new URL('./owner-manual-production-worker.mjs', import.meta.url), 'utf8');
  assert.match(productionWrapper, /export \{ OwnerCommunityApi \} from '\.\/broadcast-community-production-worker\.mjs';/);
  const workers = [];
  for (const [file, name, methods] of surfaces) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === name);
    assert.deepEqual(declaration.members.map(m => m.name?.getText(ast)), methods);
    const result = await build({ entryPoints: [root + 'server/' + file], bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*','cloudflare:workers'] });
    workers.push({ name, script: result.outputFiles[0].text, modules: true, compatibilityDate: '2026-09-14', compatibilityFlags: ['nodejs_compat'] });
  }
  workers.unshift({ name: 'test-gateway', modules: true, compatibilityDate: '2026-09-14', compatibilityFlags: ['nodejs_compat'],
    serviceBindings: { BROKER: { name: 'OwnerCommunityApi', entrypoint: 'OwnerCommunityApi' }, CONTEXT: { name: 'OwnerCommunityContext', entrypoint: 'OwnerCommunityContext' }, HTTP: 'OwnerCommunityApi' },
    script: `export default {async fetch(request,env){

      const safe=[];for(const [binding,method] of [['BROKER','generate'],['CONTEXT','claim'],['CONTEXT','assertTicket'],['CONTEXT','complete'],['CONTEXT','fail']]){
        safe.push(await env[binding][method]({sessionId:'a'.repeat(43),accessToken:'synthetic-private-bearer'},'invalid'));
      }
      const denied=[];for(const method of ['resolveOwner','runtime','query','send','verifiedSent','command','loadSession','loadSessionByTenant']){
        try{await env.BROKER[method]();denied.push(false);}catch{denied.push(true);}
      }return Response.json({safe,denied});
    }};` });
  const mf = new Miniflare(convertV4MiniflareOptions({ workers, outboundService: () => { throw Error('No external request permitted'); } }));
  t.after(() => mf.dispose());
  const data = await (await mf.dispatchFetch('https://local.test/check')).json();
  assert.equal(data.safe.length, 5); assert.ok(data.denied.every(Boolean));
  for (const result of data.safe) { assert.equal(result.ok, false); assert.match(result.error.code,/^[A-Z0-9_:-]{1,96}$/); assert.ok(result.error.status >= 400 && result.error.status <= 599); }
  assert.doesNotMatch(JSON.stringify(data), /synthetic-private-bearer|accessToken|storageKey|stack|cause/);
});
