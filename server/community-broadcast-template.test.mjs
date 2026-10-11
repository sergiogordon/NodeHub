import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCommunityBroadcast, renderCommunityBroadcast } from './community-broadcast-template.mjs';

test('reusable wording has one bounded literal placeholder and safe owner license names',()=>{
  const broadcast={category:'welcome',template:'  Welcome to {{license_name}}!  '};
  assert.equal(validateCommunityBroadcast(broadcast).template,'Welcome to {{license_name}}!');
  assert.equal(renderCommunityBroadcast(broadcast,{alias:'  José’s node (2)  '}),'Welcome to José’s node (2)!');
  for(const alias of [null,'','x'.repeat(81),'\nSTOP\nnext','{{secret}}','<script>','$&','a@b.test'])assert.equal(renderCommunityBroadcast(broadcast,{alias}),'Welcome to your node!');
  for(const template of ['', '  ', '{{license_name}}', '{{first_name}}', '{{license_name}}'.repeat(5)+' hello','Hello {secret}','x'.repeat(1201),'Hello\u0000'])assert.throws(()=>validateCommunityBroadcast({...broadcast,template}),{code:'COMMUNITY_BROADCAST_INVALID'});
  for(const value of [{...broadcast,category:'all'},{...broadcast,tenantId:'other'},[],{}])assert.throws(()=>validateCommunityBroadcast(value),{code:'COMMUNITY_BROADCAST_INVALID'});
  assert.equal(validateCommunityBroadcast(null),null);
});
