import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {localGraph} from './context72-production-preservation.mjs';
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
const recovery=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-interrupted-recovery-delta.json',import.meta.url)));
assert.equal(recovery.baselineSource,'8f20c45ec6c1449cef82982dfa52c4ad4dac4b77');
assert.deepEqual(recovery.allowedPaths,['server/license-pass.mjs','server/storage/d1-license-pass-store.mjs','server/source-routes.mjs']);
const timestampRecovery=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-provider-time-normalization-delta.json',import.meta.url)));
assert.equal(timestampRecovery.baselineSource,'bcf79f633030eeca3f5e0b20b1558b982292aefe');
assert.deepEqual(timestampRecovery.allowedPaths,['server/live-data.mjs']);
const replayOnly=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-replay-only-delta.json',import.meta.url)));
assert.equal(replayOnly.baselineSource,'eea4929698da5c491dd88c4faf3cac15ae328df2');
assert.equal(replayOnly.baselineTree,'e1ac9bcf3e303149cfc61bd6d7d94db3dafb3593');
assert.deepEqual(replayOnly.allowedPaths,['server/bff.mjs','server/license-pass.mjs']);
const mergedMain=JSON.parse(readFileSync(new URL('../docs/context72-production/current-main-graph-preservation-delta.json',import.meta.url)));
assert.equal(mergedMain.baselineSource,'195a138303c89c2227aa71d3b19a29d8291cf0b5');
assert.equal(mergedMain.baselineTree,'a942c09572c7f58ea37c58ef50adf12af73dff5a');
assert.deepEqual(mergedMain.allowedPaths,['server/luna-guides.mjs','server/luna-knowledge.mjs']);
const scalable=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-scalable-inventory-delta.json',import.meta.url)));
assert.equal(scalable.baselineSource,'867571be37c31072c5fc505bc851e864e104830a');
assert.equal(scalable.baselineTree,'76cd92c3ed10a5b8dbc2530426038ed1b5b4c868');
assert.deepEqual(scalable.allowedPaths,['server/audit-log.mjs','server/bff.mjs','server/license-directory.mjs','server/license-pass-inventory.mjs','server/license-pass-policy.mjs','server/license-pass.mjs','server/message-assist.mjs','server/license-broadcast.mjs','server/live-data.mjs','server/reward-review.mjs','server/reward-review-store.mjs','server/route-registry.mjs','server/wallet-session.mjs','server/storage/d1-session-store.mjs','server/storage/d1-license-pass-store.mjs','server/storage/d1-reward-review-store.mjs','server/storage/d1-ulo-reply-store.mjs','server/support-reply-draft.mjs','server/support-reply-policy.mjs','server/support-reply-style.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-brain.mjs','server/ulo-reply-hmac.mjs','server/ulo-reply-policy.mjs','server/ulo-reply-style.mjs','server/ulo-reply-license-metrics.mjs','server/grok-broadcast-automation.mjs','server/grok-broadcast-style.mjs','server/storage/d1-grok-broadcast-store.mjs','server/support-target-evidence.mjs','server/support-providers/openai-responses.mjs','server/support-knowledge.mjs','support/knowledge/ccv-2026-09-29.json','support/knowledge/runtime-skill.json']);
const postPr83=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-post-pr83-review-fixes-delta.json',import.meta.url)));
assert.equal(postPr83.baselineSource,'0b3d4d7abed939052a016f2f2bb9a92cc03016a5');
assert.equal(postPr83.baselineTree,'136a391426ffeab2419b88f065f40ac1f23606d1');
assert.equal(postPr83.scope,'source-and-additive-index-unsealed');
assert.equal(postPr83.productionPackageSeal,false);
assert.deepEqual(postPr83.allowedPaths,['migrations/0026_license_pass_reservation_license_lookup.sql','server/license-pass-group-overrides.mjs','server/license-pass-inventory.mjs','server/license-pass.mjs','server/storage/d1-license-pass-store.mjs','server/wallet-session.mjs']);
assert.deepEqual(postPr83.addedRuntimeFiles,['server/license-pass-group-overrides.mjs']);
assert.deepEqual(postPr83.addedMigrations,[{path:'migrations/0026_license_pass_reservation_license_lookup.sql',sha256:'9498674f0da47a518ada10360ab0607ee3edcb5c9f5fad3939bafd697471bbce'}]);
for(const migration of postPr83.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the additive lookup index migration is pinned by exact bytes');
}
const broadcastFixes=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-pr90-review-fixes-delta.json',import.meta.url)));
assert.equal(broadcastFixes.baselineSource,'b59b184c847f4dc72d5920dbb819ca85e8ed21de');
assert.equal(broadcastFixes.baselineTree,'9c18f00c9fb2b8b14170918e6feb060afbe8d02c');
assert.equal(broadcastFixes.integrationBaseSource,'4237b8b7883644f02530702bab59fd7a8243ba95');
assert.equal(broadcastFixes.integrationBaseTree,'07ebdd02e0627e055653ff6e6fbe1ce19c3c75f5');
assert.equal(broadcastFixes.scope,'source-only-candidate-unsealed');
assert.equal(broadcastFixes.productionPackageSeal,false);
assert.equal(broadcastFixes.productionDeploymentVerified,false);
assert.deepEqual(broadcastFixes.allowedPaths,['migrations/0028_grok_broadcast_delivery_recovery.sql','server/bff.mjs','server/grok-broadcast-automation.mjs','server/license-broadcast.mjs','server/reward-review-store.mjs','server/storage/d1-grok-broadcast-store.mjs','server/storage/d1-reward-review-store.mjs','server/wallet-session.mjs']);
for(const migration of broadcastFixes.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the broadcast recovery migration is pinned by exact bytes');
}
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
  for(const [path,change] of Object.entries(recovery.graphs[entry])) {
   assert.ok(recovery.allowedPaths.includes(path),'recovery cannot change another runtime feature');
   assert.equal(expected[path]??null,change.before,'recovery binds exact production8f20');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(timestampRecovery.graphs[entry]??{})) {
   assert.ok(timestampRecovery.allowedPaths.includes(path),'timestamp normalization changes only its provider boundary');
   assert.equal(expected[path]??null,change.before,'timestamp recovery binds exact PR81 production source');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(replayOnly.graphs[entry]??{})) {
   assert.ok(replayOnly.allowedPaths.includes(path),'replay validation changes only its two implementation files');
   assert.equal(expected[path]??null,change.before,'replay validation binds the exact eea4929 production source');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(mergedMain.graphs[entry]??{})) {
   assert.ok(mergedMain.allowedPaths.includes(path),'current main preservation is limited to its exact production graph delta');
   assert.equal(expected[path]??null,change.before,'current main delta starts from the recorded historical worker graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(scalable.graphs[entry]??{})) {
   assert.ok(scalable.allowedPaths.includes(path),'scalable inventory changes stay within the owner-bound pass runtime');
   assert.equal(expected[path]??null,change.before,'scalable inventory delta starts from the current reviewed replay/main source');
   assert.match(change.after,/^[0-9a-f]{64}$/,'historical scalable delta records the exact PR83 runtime bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(postPr83.graphs[entry]??{})) {
   assert.ok(postPr83.allowedPaths.includes(path),'post-PR83 follow-up delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'post-PR83 delta binds the exact merged source graph');
   const nextChange=broadcastFixes.graphs[entry]?.[path];
   if(nextChange) assert.equal(change.after,nextChange.before,'the next reviewed delta starts from the post-PR83 source bytes');
   else assert.equal(change.after,localGraph(root,entry)[path],'post-PR83 delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(broadcastFixes.graphs[entry]??{})) {
   assert.ok(broadcastFixes.allowedPaths.includes(path),'PR 90 recovery changes stay within the reviewed runtime files');
   assert.equal(expected[path]??null,change.before,'PR 90 recovery delta starts from the current main source graph');
   assert.equal(change.after,localGraph(root,entry)[path],'PR 90 recovery delta binds the exact local source-only candidate bytes');
   expected[path]=change.after;
  }
  assert.deepEqual(localGraph(root,entry),expected);
 });
}
