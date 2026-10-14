// Local rendered acceptance: standalone Community Manager + real SQLite community service.
// Every provider read is synthetic; there is no provider POST or model dependency.
/* global document, innerWidth, window, requestAnimationFrame, getComputedStyle */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createProbe } from 'node:net';
import { createServer as createViteServer } from 'vite';
import { createBroadcastCommunity } from '../server/broadcast-community.mjs';
import { createCommunityDelivery } from '../server/broadcast-community-delivery.mjs';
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
await writeFile(out+'/harness.tsx',`import React from 'react';import {createRoot} from 'react-dom/client';import {CommunityManagerWorkspace} from '../../src/components/community-manager';import {MessagesWorkspace} from '../../src/components/messages-workspace';import {DashboardShell} from '../../src/components/dashboard-shell';import {useDashboardPage} from '../../src/lib/navigation';import {connectionPresentation} from '../../src/lib/connection-state';import '../../src/index.css';const noop=()=>{};const available=!location.search.includes('owner=0');function Harness(){const active=useDashboardPage();return <DashboardShell active={active} communityAvailable={available} connection={connectionPresentation({authenticated:true,walletReady:true,checking:false,busy:false})} walletLabel="Synthetic owner" authenticated busy={false} loading={false} onLogout={noop} onConnect={noop} onRefresh={async()=>{}} demoMode={false}>{active==='Community Manager'?<CommunityManagerWorkspace available={available} onUnauthorized={noop}/>:<MessagesWorkspace communityAvailable={available} missing={[]} historyContext={{identity:'synthetic-browser',revision:0,onUnauthorized:noop}}/>}</DashboardShell>;}createRoot(document.getElementById('root')!).render(<Harness/>);`);
const report={scope:'Local synthetic standalone Community Manager, dashboard navigation, Messages and SQLite service. No live sessions, customer data, model calls or dispatch.',checks:[],screenshots:[],errors:[],requests:[],reads:[]};
const vite=await createViteServer({cacheDir:out+'/vite-cache',server:{host:'127.0.0.1',port,strictPort:true,watch:null,hmr:false},plugins:[{name:'community-synthetic-acceptance',configureServer(server){server.middlewares.use(async(req,res,next)=>{
  const url=new URL(req.url,base);if(url.pathname==='/__community_check__'){res.setHeader('content-type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;}
  if(url.pathname==='/api/licenses/messaging/inbox'){res.setHeader('content-type','application/json');res.end(JSON.stringify({version:1,route:url.pathname,state:'ok',sources:[],data:{items:[],asOf:new Date(now).toISOString(),cutoff:'2026-09-30T12:00:00Z',older:false,next:null}}));return;}
  if(!url.pathname.startsWith('/api/licenses/messaging/broadcast/')){next();return;}
  try {
    let data;
    if(url.pathname.endsWith('/community/activation')) {
      const delivery=createCommunityDelivery({store:createD1BroadcastCommunityStore({db,storageKey:'ab'.repeat(32)}),community,assertOwner:()=>{},assertTenantSession:()=>{}});
      if(req.method==='POST'){let body='';for await(const chunk of req)body+=chunk;data=await delivery.control(session,JSON.parse(body));}else data=await delivery.controlStatus(session);
    } else if(url.pathname.endsWith('/community/summary'))data=await community.summary(session);
    else if(url.pathname.endsWith('/community/audience'))data=await community.readAudience(session,{},url.searchParams.get('cursor'));
    else if(url.pathname.endsWith('/community')){
      if(req.method==='POST'){let body='';for await(const chunk of req)body+=chunk;data=await community.command(session,JSON.parse(body));}else data=await community.status(session);
    }else if(url.pathname.endsWith('/audience')){const result=await broadcast.audience({},url.searchParams);res.setHeader('content-type','application/json');res.end(JSON.stringify(result));return;}
    else throw new Error('No write/scheduling handler is available');
    res.setHeader('content-type','application/json');res.end(JSON.stringify({version:1,ok:true,data}));
  }catch(error){res.statusCode=error.status??503;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:{code:error.code??'SYNTHETIC_REVIEW_FAILED'}}));}
});}}]});
let browser;
const check=async(name,fn)=>{await fn();report.checks.push(name);console.log('PASS '+name);};
const view=(page,name)=>page.getByRole('navigation',{name:'Community Manager views'}).getByRole('button',{name,exact:false});
const navigate=async(page,name,width)=>{
  if(width<1024)await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  await page.getByRole('navigation',{name:'Primary navigation'}).filter({visible:true}).getByRole('link',{name,exact:true}).click();
};
try{
  await vite.listen();browser=await chromium.launch({...(process.env.PLAYWRIGHT_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE}:{}),headless:true,args:['--no-sandbox']});
  for(const width of [375,768,1280,1440]){
    reset();const context=await browser.newContext({viewport:{width,height:1000}});const page=await context.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(60000);
    page.on('pageerror',e=>report.errors.push(String(e)));page.on('request',r=>{const path=new URL(r.url()).pathname;if(r.method()==='POST')report.requests.push(path);else if(path.startsWith('/api/'))report.reads.push(path);});
    await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.fallback():r.abort('blockedbyclient'));
    await page.goto(base+'/__community_check__#/messages');
    await check(`${width}: standalone owner navigation and NodeHub feature explanation`,async()=>{
      await navigate(page,'Community Manager',width);await page.getByRole('heading',{name:'Community Manager',exact:true}).waitFor();
      const section=page.getByRole('region',{name:'Community Manager workspace'});await section.getByText('All enrolled ULOs included',{exact:true}).waitFor();
      assert.match(await section.textContent(),/Community Manager is a NodeHub feature/);assert.match(await section.textContent(),/Delivery is disabled/);
      assert.equal(await page.getByRole('heading',{name:'Broadcast to ULOs',exact:true}).count(),0);
      await section.getByText('How Community Manager works',{exact:true}).click();assert.match(await section.textContent(),/Messages remains your inbox/);
    });
    const section=page.getByRole('region',{name:'Community Manager workspace'});
    await view(page,'Settings').click();
    await check(`${width}: own labeled settings retain unsaved draft across views`,async()=>{
      await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('8');
      await view(page,'Recipients').click();await section.getByText('Save community controls before',{exact:false}).waitFor();assert.equal(await section.getByRole('button',{name:'Check community audience',exact:true}).isDisabled(),true);
      await view(page,'Review queue').click();await section.getByRole('button',{name:'Refresh community reviews',exact:true}).click();await section.getByText('Community reviews refreshed.',{exact:true}).waitFor();
      await section.getByRole('button',{name:'Return to unsaved settings',exact:true}).click();assert.equal(await section.getByLabel('Unanswered first message (days)',{exact:true}).inputValue(),'8');
      await section.getByRole('button',{name:'Discard unsaved changes',exact:true}).click();assert.equal(await section.getByLabel('Unanswered first message (days)',{exact:true}).inputValue(),'7');
      await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('7');
      await section.getByRole('button',{name:'Save community controls',exact:true}).focus();await page.keyboard.press('Enter');await section.getByText('Community controls saved for this account.',{exact:true}).waitFor();
    });
    await check(`${width}: owner pause and resume customize planning only`,async()=>{
      await section.getByLabel('Pause community planning',{exact:true}).check();await section.getByRole('button',{name:'Save community controls',exact:true}).click();await section.getByText('Planning paused',{exact:true}).waitFor();
      await section.getByLabel('Pause community planning',{exact:true}).uncheck();await section.getByRole('button',{name:'Save community controls',exact:true}).click();await section.getByText('All enrolled ULOs included',{exact:true}).waitFor();
    });
    await check(`${width}: reusable broadcast approval and unsaved text survive navigation`,async()=>{
      await view(page,'Broadcast').click();await section.getByLabel('Reusable message',{exact:true}).fill('Welcome to {{license_name}}! Reply here for setup help.');
      await view(page,'Recipients').click();assert.equal(await section.getByRole('button',{name:'Check community audience',exact:true}).isDisabled(),true);
      await section.getByRole('button',{name:'Return to unsaved broadcast',exact:true}).click();
      assert.equal(await section.getByLabel('Reusable message',{exact:true}).inputValue(),'Welcome to {{license_name}}! Reply here for setup help.');
      await section.getByRole('button',{name:'Approve reusable broadcast',exact:true}).click();await section.getByText('Reusable broadcast approved.',{exact:false}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const broadcastPath=`${out}/community-broadcast-${width}.png`;await page.screenshot({path:broadcastPath,fullPage:true,animations:'disabled'});report.screenshots.push(broadcastPath);
    });
    await view(page,'Recipients').click();await section.getByRole('button',{name:'Check community audience',exact:true}).click();await section.getByRole('button',{name:'Prepare this community page',exact:true}).waitFor();
    await check(`${width}: separate recipient workflow prepares useful and suppressed checks`,async()=>{
      await section.getByRole('button',{name:'Prepare this community page',exact:true}).click();await section.getByText('Checked 2 community opportunities.',{exact:false}).waitFor();
      await view(page,'Review queue').click();assert.match(await section.textContent(),/Welcome to Synthetic license-first! Reply here for setup help\./);assert.match(await section.textContent(),/Approved reusable broadcast/);assert.match(await section.textContent(),/recent enrollment/);assert.match(await section.textContent(),/first nonresponse cooldown/);assert.equal(await section.getByRole('button',{name:'Approve for QA',exact:true}).count(),1);
    });
    await check(`${width}: unread Messages alert opens the standalone review queue`,async()=>{
      await navigate(page,'Messages',width);const link=page.getByRole('link',{name:'Community Manager reviews (1)',exact:true});await link.waitFor();assert.equal(await link.getAttribute('href'),'#/community-manager');await link.click();
      await page.getByRole('heading',{name:'Community Manager',exact:true}).waitFor();await section.getByRole('button',{name:'Approve for QA',exact:true}).waitFor();assert.equal(await view(page,'Review queue').getAttribute('aria-pressed'),'true');
    });
    await check(`${width}: approval remains QA with no delivery control`,async()=>{await section.getByRole('button',{name:'Approve for QA',exact:true}).click();await section.getByText('QA review recorded. Delivery remains disabled.',{exact:true}).waitFor();assert.equal(await section.getByRole('button',{name:'Approve for QA',exact:true}).count(),0);assert.equal(await section.getByRole('heading',{name:'Review queue and recent checks',exact:true}).evaluate(n=>n===document.activeElement),true);});
    await check(`${width}: owner prepares a disabled finite scope, sees caps/expiry and pauses without dispatch`,async()=>{
      await view(page,'Activation').click();await section.getByText('Preparation: empty. Delivery disabled.',{exact:false}).waitFor();
      await section.getByRole('checkbox',{name:/Synthetic license-first/}).check();await section.getByRole('button',{name:'Save disabled preparation',exact:true}).click();
      await section.getByText('Preparation: prepared. Delivery disabled.',{exact:false}).waitFor();assert.match(await section.textContent(),/daily cap 1, total cap 1/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const activationPath=`${out}/community-activation-${width}.png`;await page.screenshot({path:activationPath,fullPage:true,animations:'disabled'});report.screenshots.push(activationPath);
      await section.getByRole('button',{name:'Pause preparation',exact:true}).click();await section.getByText('Preparation: paused. Delivery disabled.',{exact:false}).waitFor();
      await view(page,'Review queue').click();
    });
    await check(`${width}: immediate mute preserves unsaved customizations`,async()=>{
      await view(page,'Settings').click();await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('8');await view(page,'Review queue').click();
      await section.locator('li.community-review-item').filter({hasText:'Synthetic license-first'}).getByRole('button',{name:'Mute ULO',exact:true}).click();await section.getByText('Recipient protections saved immediately.',{exact:true}).waitFor();
      await view(page,'Settings').click();assert.equal(await section.getByLabel('Unanswered first message (days)',{exact:true}).inputValue(),'8');
      await section.getByLabel('Unanswered first message (days)',{exact:true}).fill('7');await section.getByRole('button',{name:'Save community controls',exact:true}).click();await section.getByText('Community controls saved for this account.',{exact:true}).waitFor();
      await view(page,'Recipients').click();await section.getByRole('button',{name:'Check community audience',exact:true}).click();await section.getByRole('button',{name:'Check and preview',exact:true}).first().click();await section.getByText('Preview checked.',{exact:false}).waitFor();await view(page,'Review queue').click();assert.match(await section.textContent(),/recipient muted/);
    });
    await check(`${width}: responsive review queue and accessible navigation`,async()=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await view(page,'Settings').focus();await page.keyboard.press('Enter');await section.getByRole('heading',{name:'Cadence and protections',exact:true}).waitFor();
      assert.equal(await section.locator('input').evaluateAll(nodes=>nodes.every(n=>n.labels?.length>0 || n.getAttribute('aria-label'))),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const settingsPath=`${out}/community-settings-${width}.png`;await page.evaluate(async()=>{document.activeElement?.blur();window.scrollTo({top:0,behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:settingsPath,fullPage:true,animations:'disabled'});report.screenshots.push(settingsPath);await view(page,'Review queue').click();
    });
    await check(`${width}: theme tokens preserve readable settings and review layouts`,async()=>{
      await page.getByRole('button',{name:'Switch to dark theme',exact:true}).click();await page.getByRole('button',{name:'Switch to light theme',exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      for (const [name,suffix] of [['Review queue',''],['Settings','-settings']]) {
        await view(page,name).click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        const darkPath=`${out}/community${suffix}-dark-${width}.png`;await page.evaluate(async()=>{document.activeElement?.blur();window.scrollTo({top:0,behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:darkPath,fullPage:true,animations:'disabled'});report.screenshots.push(darkPath);
      }
      await view(page,'Review queue').click();
      await page.getByRole('button',{name:'Switch to light theme',exact:true}).click();await page.getByRole('button',{name:'Switch to dark theme',exact:true}).waitFor();
    });
    await check(`${width}: Broadcasts has no embedded Community Manager controls`,async()=>{
      await navigate(page,'Messages',width);await page.getByText('More actions',{exact:true}).click();await page.getByRole('button',{name:'New broadcast',exact:true}).click();await page.getByRole('heading',{name:'Broadcast to ULOs',exact:true}).waitFor();assert.equal(await page.getByRole('region',{name:'Community Manager workspace'}).count(),0);
    });
    await check(`${width}: direct route, reload and browser back restore standalone page`,async()=>{
      await navigate(page,'Community Manager',width);await section.getByText('Review queue and recent checks',{exact:true}).waitFor();await page.reload();await section.getByText('Review queue and recent checks',{exact:true}).waitFor();
      await navigate(page,'Messages',width);await page.goBack();await page.getByRole('heading',{name:'Community Manager',exact:true}).waitFor();assert.equal(await view(page,'Review queue').getAttribute('aria-pressed'),'true');
    });
    const path=`${out}/community-${width}.png`;await page.evaluate(async()=>{document.activeElement?.blur();window.scrollTo({top:0,behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path,fullPage:true,animations:'disabled'});report.screenshots.push(path);await context.close();
  }
  await check('failed initial load can be retried and reduced motion is respected',async()=>{
    const context=await browser.newContext({viewport:{width:375,height:1000},reducedMotion:'reduce'});const retryPage=await context.newPage();
    let fail=true;await retryPage.route('**/api/licenses/messaging/broadcast/community',route=>fail?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'SYNTHETIC_REVIEW_FAILED'}})}):route.fallback());
    await retryPage.goto(base+'/__community_check__#/community-manager');const retry=retryPage.getByRole('button',{name:'Retry loading community controls',exact:true});await retry.waitFor();const errorPath=`${out}/community-error-375.png`;await retryPage.screenshot({path:errorPath,fullPage:true,animations:'disabled'});report.screenshots.push(errorPath);fail=false;await retry.click();
    await retryPage.getByRole('heading',{name:'Review queue and recent checks',exact:true}).waitFor();assert.equal(await retryPage.locator('.community-view').evaluate(n=>getComputedStyle(n).animationName),'none');await context.close();
  });
  const page=await browser.newPage({viewport:{width:375,height:1000}});const reads=[];page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/') && new URL(r.url()).pathname.includes('/community'))reads.push(r.url());});
  await page.goto(base+'/__community_check__?owner=0#/community-manager');await page.getByRole('heading',{name:'Owner access required',exact:true}).waitFor();
  await check('non-owner direct route cannot mount controls or request private community data',async()=>{assert.equal(await page.getByRole('region',{name:'Community Manager workspace'}).count(),0);assert.equal(reads.length,0);});
  await check('non-owner navigation hides Community Manager',async()=>{await page.getByRole('button',{name:'Open navigation',exact:true}).click();assert.equal(await page.getByRole('link',{name:'Community Manager',exact:true}).count(),0);});await page.close();
  assert.equal(report.errors.length,0);assert.equal(report.requests.some(p=>p.includes('/send/')||p.endsWith('/confirm')||p.includes('/automation/')),false);
}finally{await browser?.close();await vite.close();db.close();await writeFile(out+'/report.json',JSON.stringify(report,null,2));}
