// Local rendered acceptance: actual Broadcasts UI + real SQLite community service.
// Every provider read is synthetic; there is no provider POST or model dependency.
/* global document, innerWidth */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createProbe } from 'node:net';
import { createServer as createViteServer } from 'vite';
import { createBroadcastCommunity } from '../server/broadcast-community.mjs';
import { createMessagingBroadcast } from '../server/license-broadcast.mjs';
import { createD1BroadcastCommunityStore } from '../server/storage/d1-broadcast-community-store.mjs';
import { createSqliteD1 } from '../server/storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from '../server/storage/migration-fixtures.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out='artifacts/broadcast-community';await mkdir(out,{recursive:true});
const probe=createProbe();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const base=`http://127.0.0.1:${port}`,now=Date.parse('2026-10-07T12:00:00Z');
const session={tenantId:'synthetic-owner-tenant',subjectId:'synthetic-uno'};
let db,community,broadcast;
const reset=()=>{
  db?.close();db=createSqliteD1();db.exec(readMigrationSql());
  const eligibility=id=>({activeLeaseId:'lease-'+id,conversationId:'thread-'+id,isEligible:true,reason:'OK',unoUserId:session.subjectId,uloUserId:'ulo-'+id,unoOptedIn:true,uloOptedIn:true});
  broadcast=createMessagingBroadcast({sessions:{requireSession:async()=>session},readMessagingOptIn:async()=>true,
    readLicenseIdentities:async()=>['first','second'].map(id=>({id:'license-'+id,alias:'Synthetic '+id+' node',isBound:true,isLeased:true})),
    readMessagingEligibility:async(s,id)=>[eligibility(id)],now:()=>now});
  community=createBroadcastCommunity({store:createD1BroadcastCommunityStore({db,storageKey:'ab'.repeat(32),now:()=>now}),assertOwner:()=>{},now:()=>now,defaultEnabledTenantId:session.tenantId,
    loadTarget:async(s,{licenseId})=>({licenseId,leaseId:'lease-'+licenseId,conversationId:'thread-'+licenseId,alias:'Synthetic '+licenseId,leaseStartAt:'2026-10-06T00:00:00Z',status:{flagged:false},eligibility:eligibility(licenseId)}),
    loadConversation:async(s,t)=>({conversation:{id:t.conversationId,licenseId:t.licenseId,leaseId:t.leaseId,unoUserId:s.subjectId,uloUserId:t.eligibility.uloUserId},myOptIn:true,theirOptIn:true,isArchived:false,hasMore:false,
      messages:t.licenseId==='license-second'?[{id:'unanswered',senderUserId:s.subjectId,body:'Previous helpful message',sentAt:'2026-10-04T12:00:00Z'}]:[]}),
    loadSupportState:async()=>false,audience:(context,cursor)=>broadcast.communityAudience(context,cursor)});
};reset();
const html=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/artifacts/broadcast-community/harness.tsx"></script></body></html>`;
await writeFile(out+'/harness.tsx',`import React from 'react';import {createRoot} from 'react-dom/client';import {MessageBroadcastPanel} from '../../src/components/messages-broadcast';import '../../src/index.css';const noop=()=>{};createRoot(document.getElementById('root')!).render(<main className="mx-auto max-w-5xl p-4"><MessageBroadcastPanel identity="synthetic-browser" revision={0} onUnauthorized={noop} onClose={noop} communityAvailable={!location.search.includes('owner=0')} /></main>);`);
const report={scope:'Local synthetic Broadcasts UI and SQLite community service. No live sessions, customer data, model calls or dispatch.',checks:[],screenshots:[],errors:[],requests:[]};
const vite=await createViteServer({cacheDir:out+'/vite-cache',server:{host:'127.0.0.1',port,strictPort:true},plugins:[{name:'community-synthetic-acceptance',configureServer(server){server.middlewares.use(async(req,res,next)=>{
  const url=new URL(req.url,base);if(url.pathname==='/__community_check__'){res.setHeader('content-type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;}
  if(!url.pathname.startsWith('/api/licenses/messaging/broadcast/')){next();return;}
  try {
    let data;
    if(url.pathname.endsWith('/community/audience'))data=await community.readAudience(session,{},url.searchParams.get('cursor'));
    else if(url.pathname.endsWith('/community')){
      if(req.method==='POST'){let body='';for await(const chunk of req)body+=chunk;data=await community.command(session,JSON.parse(body));}else data=await community.status(session);
    }else if(url.pathname.endsWith('/audience')){const result=await broadcast.audience({},url.searchParams);res.setHeader('content-type','application/json');res.end(JSON.stringify(result));return;}
    else throw new Error('No write/scheduling handler is available');
    res.setHeader('content-type','application/json');res.end(JSON.stringify({version:1,ok:true,data}));
  }catch(error){res.statusCode=error.status??503;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:{code:error.code??'SYNTHETIC_REVIEW_FAILED'}}));}
});}}]});
let browser;
const check=async(name,fn)=>{await fn();report.checks.push(name);console.log('PASS '+name);};
try{
  await vite.listen();browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE??'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
  for(const width of [375,768,1280,1440]){
    reset();const context=await browser.newContext({viewport:{width,height:1000}});const page=await context.newPage();page.setDefaultTimeout(10000);
    page.on('pageerror',e=>report.errors.push(String(e)));page.on('request',r=>{if(r.method()==='POST')report.requests.push(new URL(r.url()).pathname);});
    await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.fallback():r.abort('blockedbyclient'));
    await page.goto(base+'/__community_check__');const section=page.getByRole('region',{name:'Community manager'});
    await check(`${width}: designated owner default and delivery boundary visible`,async()=>{await section.getByText('Cadence and protections',{exact:false}).waitFor();assert.match(await section.textContent(),/Enabled for all enrolled ULOs/);assert.match(await section.textContent(),/Delivery is disabled/);});
    await section.locator('summary').filter({hasText:'Cadence and protections'}).click();
    await check(`${width}: labeled owner controls, unsaved protection and keyboard save`,async()=>{
      await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('8');await section.getByText('Save community controls before').waitFor();assert.equal(await section.getByRole('button',{name:'Check community audience',exact:true}).isDisabled(),true);
      await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('7');
      await section.getByRole('button',{name:'Save community controls',exact:true}).focus();await page.keyboard.press('Enter');await section.getByText('Community controls saved for this account.',{exact:true}).waitFor();
    });
    await section.getByRole('button',{name:'Check community audience',exact:true}).click();
    await section.getByRole('button',{name:'Prepare this community page',exact:true}).waitFor();
    await check(`${width}: actual SQLite previews distinguish useful welcome and unanswered cooldown`,async()=>{
      await section.getByRole('button',{name:'Prepare this community page',exact:true}).click();await section.getByText('Checked 2 community opportunities.',{exact:false}).waitFor();
      assert.match(await section.textContent(),/recent enrollment/);assert.match(await section.textContent(),/first nonresponse cooldown/);assert.equal(await section.getByRole('button',{name:'Approve for QA',exact:true}).count(),1);
    });
    await check(`${width}: approval records QA and no delivery capability`,async()=>{await section.getByRole('button',{name:'Approve for QA',exact:true}).click();await section.getByText('QA review recorded. Delivery remains disabled.',{exact:true}).waitFor();assert.equal(await section.getByRole('button',{name:'Approve for QA',exact:true}).count(),0);});
    await check(`${width}: mute immediately suppresses a fresh preview`,async()=>{
      await section.locator('li.community-review-item').filter({hasText:'Synthetic license-first'}).getByRole('button',{name:'Mute ULO',exact:true}).click();await section.getByText('Recipient protections saved immediately.',{exact:true}).waitFor();
      await section.getByRole('button',{name:'Check and preview',exact:true}).first().click();await section.getByText('Preview checked.',{exact:false}).waitFor();assert.match(await section.textContent(),/recipient muted/);
    });
    await check(`${width}: responsive page and accessible visible field names`,async()=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await section.locator('input').evaluateAll(nodes=>nodes.every(n=>n.labels?.length>0 || n.getAttribute('aria-label'))),true);
      await section.scrollIntoViewIfNeeded();
    });
    const path=`${out}/community-${width}.png`;await page.screenshot({path,fullPage:true});report.screenshots.push(path);await context.close();
  }
  const page=await browser.newPage();await page.goto(base+'/__community_check__?owner=0');await page.getByText('Broadcast to ULOs',{exact:true}).waitFor();
  await check('non-owner session hides all community review controls',async()=>assert.equal(await page.getByRole('region',{name:'Community manager'}).count(),0));await page.close();
  assert.equal(report.errors.length,0);assert.equal(report.requests.some(p=>p.includes('/send/')||p.endsWith('/confirm')||p.includes('/automation/')),false);
}finally{await browser?.close();await vite.close();db.close();await writeFile(out+'/report.json',JSON.stringify(report,null,2));}
