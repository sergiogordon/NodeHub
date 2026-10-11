// Synthetic localhost only: real editor/storage/client; no provider, clipboard or customer sends.
/* global document, innerWidth */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createViteServer } from 'vite';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out='artifacts/message-draft-provenance';await mkdir(out,{recursive:true});
const report={scope:'synthetic localhost editor persistence and read-only run recovery',checks:[],failures:[],browserErrors:[]};
const html=`<div id="root"></div><script type="module">import React from 'react';import{createRoot}from'react-dom/client';import{LicenseMessaging}from'/src/components/license-messaging.tsx';import'/src/index.css';function App(){const[id,setId]=React.useState(null);return React.createElement(React.Fragment,null,...['one','two'].map(x=>React.createElement('button',{onClick:()=>setId(x)},'Open '+x)),React.createElement('button',{onClick:()=>setId(null)},'Close editor'),id&&React.createElement(LicenseMessaging,{key:id,identity:'synthetic-owner',revision:1,onUnauthorized:()=>setId(null),licenseId:'license-'+id,conversationId:'conversation-'+id,page:1}))}createRoot(document.getElementById('root')).render(React.createElement(App));</script>`;
const vite=await createViteServer({cacheDir:out+'/vite-cache',server:{host:'127.0.0.1',port:0},plugins:[{name:'provenance-harness',configureServer(server){server.middlewares.use('/__provenance',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__provenance',html));});}}]});
let browser;
try{
 await vite.listen();const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL??'chrome',headless:true});
 for(const width of [375,768,1280,1440]){
  const context=await browser.newContext({viewport:{width,height:1000}});let generations=0,copies=0,feedback=0,sends=0,readFailure=null,feedbackFailure=null,foreign=false,newMessage=false,holdRead=null,holdFeedback=null,feedbackEntered=null;
  const stamp=new Date().toISOString(),ref=id=>'threadref-'+(id==='one'?'a':'b').repeat(40);
  const runs=new Map();const makeRun=id=>({runId:'run-'+id,scopeId:ref(id),conversationRef:ref(id),licenseId:'license-'+id,latestMessageId:'inbound-'+id,unansweredMessageIds:['inbound-'+id],availability:'generated',customerDraft:'Synthetic generated reply '+id,historyPartial:false,reviewReasons:['operator_review'],deliveryPermission:'copy_only',summary:'Synthetic reply',reason:null,decision:null,finalReply:null,approvedAt:null,copiedAt:null,verifiedSentAt:null,parentRunId:null,provenance:null,createdAt:stamp,updatedAt:stamp});
  for(const id of ['one','two'])runs.set('run-'+id,makeRun(id));
  await context.addInitScript(()=>{globalThis.__clipboard=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>globalThis.__clipboard.push(text)}});});
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());if(u.origin!==base)return route.abort('blockedbyclient');if(!u.pathname.startsWith('/api/'))return route.fallback();
   if(u.pathname.includes('/send/')){sends++;return route.abort('blockedbyclient');}
   if(u.pathname==='/api/licenses/messaging'){
    const id=u.searchParams.get('licenseId').replace('license-','');return route.fulfill({json:{version:1,ok:true,route:u.pathname,state:'ok',sources:[],data:{source:'synthetic',sendingEnabled:false,deliveryUnconfirmed:false,replyAssist:{mode:'model',provider:'synthetic-support',model:'fixture'},licenseId:'license-'+id,conversationRef:ref(id),draftScope:ref(id),alias:'Operator '+id,lease:{startAt:stamp,endAt:stamp},eligibility:{isEligible:true,reason:'OK',myOptedIn:true,theirOptedIn:true},conversation:{createdAt:stamp,updatedAt:stamp,isArchived:false,myOptIn:true,theirOptIn:true,hasMore:false,unreadCount:1,messages:[{id:(newMessage?'new-':'inbound-')+id,body:'Synthetic question',sentAt:stamp,readAt:null,isMine:false,readState:'unread'}]},fetchedAt:stamp}}});
   }
   if(u.pathname==='/api/licenses/messaging/support-brain/runs'){
    generations++;const body=route.request().postDataJSON(),id=body.licenseId.replace('license-','');return route.fulfill({json:{version:1,ok:true,data:runs.get('run-'+id)}});
   }
   const id=u.pathname.split('/').find(x=>x.startsWith('run-')),run=runs.get(id);
   if(u.pathname.endsWith('/feedback')){
    feedback++;if(holdFeedback){feedbackEntered?.();await holdFeedback;}if(feedbackFailure)return route.fulfill({status:409,json:{error:{code:feedbackFailure}}});const body=route.request().postDataJSON();Object.assign(run,{decision:body.decision,finalReply:body.finalReply,approvedAt:stamp});return route.fulfill({json:{version:1,ok:true,data:run}});
   }
   if(u.pathname.endsWith('/copied')){copies++;return route.fulfill({json:{version:1,ok:true,data:{...run,copiedAt:stamp}}});}
   if(run){if(holdRead)await holdRead;if(readFailure)return route.fulfill({status:409,json:{error:{code:readFailure}}});return route.fulfill({json:{version:1,route:u.pathname,state:'ok',sources:[],data:foreign?runs.get('run-two'):run}});}
   return route.fulfill({json:{version:1,ok:true,data:null}});
  });
  const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>report.browserErrors.push(String(e)));
  const key='nodehub.message.draft.v1:'+encodeURIComponent('synthetic-owner:thread/conversation-one');
  const open=async(p=page,id='one')=>{await p.getByRole('button',{name:'Open '+id,exact:true}).click();await p.locator('textarea').waitFor();};
  const ready=async(p=page)=>{await p.getByRole('button',{name:'Approve draft',exact:true}).waitFor();await p.getByText('Restoring the saved AI draft for review…',{exact:true}).waitFor({state:'hidden'});};
  const locked=async(p=page)=>assert.equal(await p.getByRole('button',{name:'Copy reply',exact:true}).isDisabled(),true);
  const approve=async(p=page)=>{await p.getByRole('button',{name:'Approve draft',exact:true}).click();await p.getByText('Draft approved and saved. Nothing has been sent.',{exact:true}).waitFor();};
  const check=async(name,fn)=>{await fn();report.checks.push(`${width}: ${name}`);console.log('PASS '+width+': '+name);};
  await page.goto(base+'/__provenance');await open();
  await check('generation stores body and binding atomically; reload and new tab remain unapproved',async()=>{
   await page.getByRole('button',{name:'Suggest reply',exact:true}).click();await ready();await locked();
   const cached=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);assert.equal(cached.provenance.runId,'run-one');assert.equal(cached.provenance.origin,'model');assert.equal(cached.body,'Synthetic generated reply one');assert.equal('approvedAt'in cached,false);
   await page.reload();await open();await ready();await locked();assert.equal(generations,1);
   const tab=await context.newPage();await tab.goto(base+'/__provenance');await open(tab);await ready(tab);await locked(tab);assert.equal(await tab.locator('textarea').inputValue(),cached.body);await tab.close();assert.equal(generations,1);
  });
  await check('explicit approval is required again after reload; edits including empty text retain model origin',async()=>{
   await approve();assert.equal(await page.getByRole('button',{name:'Copy reply',exact:true}).isEnabled(),true);await page.reload();await open();await ready();await locked();
   await approve();await page.locator('textarea').fill('Temporary edit');await page.locator('textarea').fill('Synthetic generated reply one');await locked();await page.locator('textarea').fill('');await page.locator('textarea').fill('Edited model reply');await locked();
   await page.reload();await open();await ready();await locked();assert.equal(await page.locator('textarea').inputValue(),'Edited model reply');assert.equal(generations,1);
  });
  await check('knowledge and consent failures preserve text and block copy; retry only reads existing run',async()=>{
   for(const code of ['KNOWLEDGE_CHANGED','OWNER_BETA_CONTEXT_CONSENT_CHANGED']){readFailure=code;await page.reload();await open();await page.getByText(/Saved AI draft could not be verified/).waitFor();await locked();assert.equal(await page.locator('textarea').inputValue(),'Edited model reply');}
   readFailure=null;await page.getByRole('button',{name:'Retry saved draft verification',exact:true}).click();await ready();await locked();assert.equal(generations,1);
   await approve();feedbackFailure='KNOWLEDGE_CHANGED';await page.getByRole('button',{name:'Copy reply',exact:true}).click();await page.getByText(/Your reply was not approved for copying/).waitFor();assert.deepEqual(await page.evaluate(()=>globalThis.__clipboard),[]);feedbackFailure=null;
  });
  await check('foreign run and newer inbound cannot restore approval or change saved text',async()=>{
   foreign=true;await page.reload();await open();await page.getByText(/Saved AI draft could not be verified/).waitFor();await locked();foreign=false;newMessage=true;await page.reload();await open();await page.getByText(/Saved AI draft could not be verified/).waitFor();await locked();assert.equal(await page.locator('textarea').inputValue(),'Edited model reply');newMessage=false;
  });
  await check('navigation aborts late recovery and never applies it to another conversation',async()=>{
   let release;holdRead=new Promise(r=>release=r);await page.reload();await open();await page.getByText('Restoring the saved AI draft for review…',{exact:true}).waitFor();await open(page,'two');await page.locator('textarea').fill('Other manual text');holdRead=null;release();assert.equal(await page.locator('textarea').inputValue(),'Other manual text');await open();await ready();await locked();assert.equal(generations,1);
  });
  await check('another tab edit invalidates approval and cannot be overwritten by stale unmount',async()=>{
   await approve();const tab=await context.newPage();await tab.goto(base+'/__provenance');await open(tab);await ready(tab);await tab.locator('textarea').fill('Other tab model edit');await page.getByText(/Another tab changed this saved draft/).waitFor();await locked();await page.getByRole('button',{name:'Close editor',exact:true}).click();assert.equal(await tab.locator('textarea').inputValue(),'Other tab model edit');const stored=await tab.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);assert.equal(stored.body,'Other tab model edit');assert.equal(stored.provenance.origin,'model');await tab.close();await open();await ready();await locked();assert.equal(await page.locator('textarea').inputValue(),stored.body);
  });
  await check('concurrent tab change during server pre-copy validation prevents clipboard access',async()=>{
   await approve();let release,entered;const started=new Promise(r=>entered=r);holdFeedback=new Promise(r=>release=r);feedbackEntered=entered;
   await page.getByRole('button',{name:'Copy reply',exact:true}).click();await started;
   const tab=await context.newPage();await tab.goto(base+'/__provenance');await open(tab);await ready(tab);await tab.locator('textarea').fill('Concurrent preflight edit');await page.getByText(/Another tab changed this saved draft/).waitFor();holdFeedback=null;feedbackEntered=null;release();await page.getByRole('button',{name:'Copy reply',exact:true}).waitFor();await locked();assert.deepEqual(await page.evaluate(()=>globalThis.__clipboard),[]);assert.equal(copies,0);await tab.close();await page.getByRole('button',{name:'Close editor',exact:true}).click();await open();await ready();assert.equal(await page.locator('textarea').inputValue(),'Concurrent preflight edit');
  });
  await check('legacy text is preserved and needs explicit review after reload and edits',async()=>{
   await page.getByRole('button',{name:'Close editor',exact:true}).click();await page.evaluate(k=>localStorage.setItem(k,'Legacy untyped saved reply'),key);await open();await locked();assert.equal(await page.locator('textarea').inputValue(),'Legacy untyped saved reply');await page.getByRole('button',{name:'Approve saved text after review',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Copy reply',exact:true}).isEnabled(),true);await page.locator('textarea').fill('Legacy edited');await locked();await page.reload();await open();await locked();assert.equal(await page.locator('textarea').inputValue(),'Legacy edited');assert.equal(generations,1);
  });
  await check('malformed model provenance cannot become manual or enable delivery',async()=>{
   await page.getByRole('button',{name:'Close editor',exact:true}).click();await page.evaluate(k=>localStorage.setItem(k,JSON.stringify({version:2,body:'Retained invalid model draft',provenance:{origin:'model',runId:'bad id'}})),key);await open();await page.getByText(/Saved draft provenance is invalid/).waitFor();await locked();assert.equal(await page.locator('textarea').inputValue(),'Retained invalid model draft');assert.equal(sends,0);assert.equal(copies,0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:`${out}/locked-${width}.png`,fullPage:true});assert.ok(feedback>0);
  });
  await context.close();
 }
}catch(error){report.failures.push(String(error));throw error;}
finally{await browser?.close();await vite.close();await writeFile(out+'/report.json',JSON.stringify(report,null,2)+'\n');}
assert.equal(report.browserErrors.length,0);console.log(JSON.stringify({checks:report.checks.length,failures:report.failures,browserErrors:report.browserErrors}));
