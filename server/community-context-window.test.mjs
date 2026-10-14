import test from 'node:test';
import assert from 'node:assert/strict';
import { communityGenerationContext } from './community-context-window.mjs';
const now=Date.parse('2026-10-09T12:00:00Z'), cutoff=now-72*3600000;
test('Community model context uses inclusive rolling UTC72h cutoff and never old fallback',()=>{
 const rows=[{id:'old',at:cutoff-1},{id:'cutoff',at:cutoff},{id:'late-arrival',at:now-1000}];
 assert.deepEqual(communityGenerationContext(rows,now).messages.map(m=>m.id),['cutoff','late-arrival']);
 assert.deepEqual(rows.map(m=>m.id),['old','cutoff','late-arrival'],'full safety history is not mutated');
 assert.throws(()=>communityGenerationContext([rows[0]],now),{code:'COMMUNITY_RECENT_ACTIVITY_REQUIRED'});
 assert.throws(()=>communityGenerationContext([],now),{code:'COMMUNITY_RECENT_ACTIVITY_REQUIRED'});
 for(const at of [undefined,NaN,now+1])assert.throws(()=>communityGenerationContext([{at}],now),{code:'COMMUNITY_CONTEXT_INVALID'});
});
