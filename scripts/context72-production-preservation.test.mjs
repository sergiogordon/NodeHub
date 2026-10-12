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
assert.deepEqual(identity.allowedPaths,['server/owner-beta-context-consent.mjs','server/owner-beta-identity.mjs','server/owner-beta-session-proof.mjs']);
const context72Entries=['server/owner-context72-owner-manual-api.mjs','server/owner-context72-broadcast-community-production-api.mjs'];
assert.deepEqual(Object.keys(identity.graphs).sort(),[...Object.keys(manifest.graphs),...context72Entries].sort(),'identity delta must enumerate every protected entrypoint');
assert.deepEqual(Object.keys(identity.graphs['server/owner-manual-api.mjs']).sort(),['server/owner-beta-identity.mjs','server/owner-beta-session-proof.mjs'],'identity delta must pin every and only allowed manual graph change');
for(const entry of context72Entries)assert.deepEqual(Object.keys(identity.graphs[entry]).sort(),['server/owner-beta-context-consent.mjs','server/owner-beta-identity.mjs'],'context72 graph delta must pin every and only the consent identity change');
assert.deepEqual(Object.keys(identity.context72BaselineGraphs).sort(),[...context72Entries].sort(),'context72 deltas must carry complete deployed baseline source graphs');
assert.deepEqual(identity.graphs['server/cloudflare-worker.mjs'],{},'the public production runtime must remain unchanged');
assert.equal(BETA_CONTEXT_ACCOUNT_ID,'acct_16cf963c3e7d43ec9c9fb174de9b232c');
assert.equal(CANONICAL_CONTEXT_ACCOUNT_ID,'acct_0a61587b405e4210b9fce96dbf3b498b');
const privateAssembly=JSON.parse(readFileSync(new URL('../docs/context72-production/private-assembly-files.json',import.meta.url)));
const privateConsent=privateAssembly.find(row=>row.privateAlias==='server/owner-beta-context-consent.mjs');
assert.equal(privateConsent?.privateSha256,identity.graphs[context72Entries[0]]['server/owner-beta-context-consent.mjs'].after,'private assembly must pin the reviewed consent module');
const privateIdentity=privateAssembly.find(row=>row.privateAlias==='server/owner-beta-identity.mjs');
assert.equal(privateIdentity?.sourceSha256,identity.graphs[context72Entries[0]]['server/owner-beta-identity.mjs'].after,'private assembly must include the fixed mapping module');
assert.equal(privateIdentity?.privateSha256,privateIdentity?.sourceSha256,'the fixed mapping module must be assembled byte-for-byte');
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
for(const entry of context72Entries) {
 test('pins the complete private context72 production graph '+entry,()=>{
  const baseline=identity.context72BaselineGraphs[entry];
  assert.ok(Object.hasOwn(baseline,entry),'the baseline graph must include its entrypoint');
  for(const hash of Object.values(baseline))assert.match(hash,/^[0-9a-f]{64}$/,'every baseline graph file must be content-pinned');
  const expected={...baseline};
  for(const [path,change] of Object.entries(identity.graphs[entry])) {
   assert.ok(identity.allowedPaths.includes(path),'only reviewed owner identity files may change the context72 graph');
   assert.equal(baseline[path]??null,change.before,'context72 delta must bind the exact deployed source graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  assert.deepEqual(localGraph(root,entry),expected);
 });
}
