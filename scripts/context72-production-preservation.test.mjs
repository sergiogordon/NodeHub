import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {localGraph} from './context72-production-preservation.mjs';
import {BETA_CONTEXT_ACCOUNT_ID, CANONICAL_CONTEXT_ACCOUNT_ID} from '../server/owner-beta-identity.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('../docs/context72-production/legacy-source-graphs.json',import.meta.url)));
const delta=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-reviewed-delta.json',import.meta.url)));
const manualDelta=JSON.parse(readFileSync(new URL('../docs/context72-production/messages-owner-manual-reviewed-delta.json',import.meta.url)));
assert.deepEqual(manualDelta.allowedPaths,['server/support-providers/owner-manual-openai-responses.mjs']);
assert.deepEqual(manualDelta.graphs['server/cloudflare-worker.mjs'],{},'general production runtime must remain unchanged');
const pilot=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-cap1-pilot-delta.json',import.meta.url)));
assert.equal(pilot.baselineSource,'4a8f4ef0c6cc56103b090c81c876d8f83dfba7b3');
assert.deepEqual(pilot.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/license-pass-policy.mjs','server/license-pass-cap1-pilot.mjs']);
const community=JSON.parse(readFileSync(new URL('../docs/context72-production/community-executor-reviewed-delta.json',import.meta.url)));
assert.equal(community.baselineSource,'945f49c0d2858e148c2ac53e9e02fae7146d7cf4');
assert.deepEqual(community.allowedPaths,['server/beta-policy.mjs','server/bff.mjs','server/broadcast-community.mjs','server/broadcast-community-policy.mjs','server/broadcast-community-knowledge.mjs','server/broadcast-community-delivery.mjs','server/broadcast-community-planner.mjs','server/storage/d1-broadcast-community-store.mjs','server/community-broadcast-template.mjs','server/community-context-window.mjs','server/community-production-executor.mjs']);
const identity=JSON.parse(readFileSync(new URL('../docs/context72-production/owner-beta-identity-reviewed-delta.json',import.meta.url)));
assert.equal(identity.baselineSource,'8f20c45ec6c1449cef82982dfa52c4ad4dac4b77');
assert.deepEqual(identity.allowedPaths,['server/owner-beta-identity.mjs','server/owner-beta-session-proof.mjs']);
assert.deepEqual(Object.keys(identity.graphs),Object.keys(manifest.graphs),'identity delta must enumerate every protected entrypoint');
assert.deepEqual(Object.keys(identity.graphs['server/owner-manual-api.mjs']).sort(),[...identity.allowedPaths].sort(),'identity delta must pin every and only allowed manual graph change');
assert.deepEqual(identity.graphs['server/cloudflare-worker.mjs'],{},'the public production runtime must remain unchanged');
assert.equal(BETA_CONTEXT_ACCOUNT_ID,'acct_16cf963c3e7d43ec9c9fb174de9b232c');
assert.equal(CANONICAL_CONTEXT_ACCOUNT_ID,'acct_0a61587b405e4210b9fce96dbf3b498b');
for (const [entry,graph] of Object.entries(manifest.graphs)) {
 test('preserves legacy source graph except the pinned License Pass delta '+entry,()=>{
  const expected={...graph};
  for(const [path,change] of Object.entries(delta.graphs[entry])) {
   assert.equal(graph[path]??null,change.before,'delta must bind the unchanged deployed baseline');
   if(change.after===null) delete expected[path]; else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(manualDelta.graphs[entry])) {
   assert.ok(manualDelta.allowedPaths.includes(path),'only the reviewed private provider may change');
   assert.equal(expected[path]??null,change.before,'private delta must bind deployed production0a');
   if(change.after===null) delete expected[path]; else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(pilot.graphs[entry])) {
   assert.ok(pilot.allowedPaths.includes(path),'pilot cannot promote another feature graph');
   assert.equal(expected[path]??null,change.before,'pilot delta must bind the exact previously deployed graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(community.graphs[entry])) {
   assert.ok(community.allowedPaths.includes(path),'community cannot change another feature');
   assert.equal(expected[path]??null,change.before,'community delta binds exact production945');
   if(path==='server/beta-policy.mjs'){assert.equal(change.before,null);assert.equal(change.after,'be2c81eb3483d3f1c2d848dd21a2425b6646711169857441486c7dea162b7a99','new import retains exact945 beta policy bytes');}
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(identity.graphs[entry])) {
   assert.ok(identity.allowedPaths.includes(path),'identity hardening is limited to the pinned mapping and proof');
   assert.equal(expected[path]??null,change.before,'identity delta binds the verified production graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  assert.deepEqual(localGraph(root,entry),expected);
 });
}
