import assert from 'node:assert/strict';
import test from 'node:test';
import {readMessageDraftSnapshot,writeMessageDraftSnapshot,writeMessageDraft,messageDraftStorageKey} from '../src/lib/message-templates.ts';
const storage=()=>{const map=new Map();return{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
const model={origin:'model',runId:'run-one',licenseId:'license-one',conversationRef:'threadref-one',latestMessageId:'message-one'};
test('body and model binding persist together without approval; empty edits preserve provenance',()=>{
 const s=storage();let w=writeMessageDraftSnapshot('owner','thread/one','Generated text',model,null,s);assert.equal(w.ok,true);let r=readMessageDraftSnapshot('owner','thread/one',s);assert.deepEqual(r.provenance,model);assert.equal(r.body,'Generated text');assert.equal('approvedAt'in JSON.parse(r.raw),false);
 w=writeMessageDraftSnapshot('owner','thread/one','',model,r.raw,s);assert.equal(w.ok,true);r=readMessageDraftSnapshot('owner','thread/one',s);assert.deepEqual(r.provenance,model);assert.equal(r.body,'');
 assert.equal(writeMessageDraft('owner','thread/one','Edited text',s),true);assert.deepEqual(readMessageDraftSnapshot('owner','thread/one',s).provenance,model);
});
test('older untyped bodies preserve text with unknown origin, including JSON-looking literal text',()=>{
 const s=storage(),key=messageDraftStorageKey('owner','thread/one');for(const body of ['Old reply','{"text":"literal reply"}']){s.setItem(key,body);const r=readMessageDraftSnapshot('owner','thread/one',s);assert.equal(r.body,body);assert.equal(r.provenance.origin,'legacy');}
});
test('invalid model metadata cannot downgrade to manual or discard retained text',()=>{
 const s=storage(),key=messageDraftStorageKey('owner','thread/one');s.setItem(key,JSON.stringify({version:2,body:'Keep text',provenance:{origin:'model',runId:'bad id'}}));const r=readMessageDraftSnapshot('owner','thread/one',s);assert.equal(r.body,'Keep text');assert.equal(r.provenance.origin,'unresolved');
});
test('stale-tab write and clear refuse to overwrite a newer model edit',()=>{
 const s=storage();const first=writeMessageDraftSnapshot('owner','thread/one','Original',model,null,s);const second=writeMessageDraftSnapshot('owner','thread/one','Other tab edit',model,first.raw,s);assert.equal(second.ok,true);assert.equal(writeMessageDraftSnapshot('owner','thread/one','Stale manual',{origin:'manual'},first.raw,s).ok,false);assert.equal(writeMessageDraftSnapshot('owner','thread/one','',{origin:'manual'},first.raw,s).ok,false);assert.equal(readMessageDraftSnapshot('owner','thread/one',s).body,'Other tab edit');
});
test('records are scoped to owner and thread and fail closed when storage throws',()=>{
 const s=storage();writeMessageDraftSnapshot('owner','thread/one','Private',model,null,s);assert.equal(readMessageDraftSnapshot('other','thread/one',s).body,'');assert.equal(readMessageDraftSnapshot('owner','thread/two',s).body,'');const broken={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};assert.equal(readMessageDraftSnapshot('owner','thread/one',broken).provenance.origin,'unresolved');assert.equal(writeMessageDraftSnapshot('owner','thread/one','x',model,null,broken).ok,false);
});
