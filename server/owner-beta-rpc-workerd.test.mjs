import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const surfaces = [
  ['owner-manual-production-worker.mjs', 'OwnerManualDraftApi', ['status','setTesting','create','get','feedback','copied','scheduleStatus','setSchedule','assertSchedulerAuthority','createScheduledNativeRun']],
  ['owner-beta-api-worker.mjs', 'OwnerBetaApi', ['status','create','get','feedback','copied','scheduleStatus','setSchedule','assertSchedulerAuthority','createScheduledNativeRun']],
  ['owner-beta-application-worker.mjs', 'OwnerBetaContext', ['setTesting','scheduleStatus','setSchedule','tick','snapshot']],
];
test('named private RPC exposes only the reviewed methods; workerd preserves deny envelopes and HTTP deny-all', { timeout: 60000 }, async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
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
    serviceBindings: { MANUAL: { name: 'OwnerManualDraftApi', entrypoint: 'OwnerManualDraftApi' }, BROKER: { name: 'OwnerBetaApi', entrypoint: 'OwnerBetaApi' }, CONTEXT: { name: 'OwnerBetaContext', entrypoint: 'OwnerBetaContext' }, HTTP: 'OwnerBetaApi' },
    script: `export default {async fetch(request,env){
      if(new URL(request.url).pathname==='/http')return env.HTTP.fetch(request);
      const safe=[];for(const [binding,method] of [['BROKER','status'],['BROKER','create'],['BROKER','get'],['BROKER','feedback'],['BROKER','copied'],['BROKER','scheduleStatus'],['BROKER','setSchedule'],['BROKER','assertSchedulerAuthority'],['BROKER','createScheduledNativeRun'],['CONTEXT','snapshot'],['CONTEXT','scheduleStatus'],['CONTEXT','setSchedule'],['CONTEXT','tick']]){
        safe.push(await env[binding][method]({sessionId:'a'.repeat(43),accessToken:'synthetic-private-bearer'},'invalid'));
      }for(const method of ['assertSchedulerAuthority','createScheduledNativeRun'])safe.push(await env.MANUAL[method]({sessionId:'a'.repeat(43),accessToken:'synthetic-private-bearer'},'invalid'));
      const denied=[];for(const method of ['resolveOwner','runtime','query','send','verifiedSent','command','loadSession','loadSessionByTenant']){
        try{await env.BROKER[method]();denied.push(false);}catch{denied.push(true);}
      }return Response.json({safe,denied});
    }};` });
  const mf = new Miniflare(convertV4MiniflareOptions({ workers, outboundService: () => { throw Error('No external request permitted'); } }));
  t.after(() => mf.dispose());
  assert.equal((await mf.dispatchFetch('https://local.test/http')).status, 403);
  const data = await (await mf.dispatchFetch('https://local.test/check')).json();
  assert.equal(data.safe.length, 15); assert.ok(data.denied.every(Boolean));
  for (const result of data.safe) { assert.equal(result.ok, false); assert.match(result.error.code,/^[A-Z0-9_:-]{1,96}$/); assert.ok(result.error.status >= 400 && result.error.status <= 599); }
  assert.doesNotMatch(JSON.stringify(data), /synthetic-private-bearer|accessToken|storageKey|stack|cause/);
});
