// Real UI/client/server audience walk with encrypted SQLite checkpoints.
// Loopback only; no credentials, provider requests, model calls or sends.
/* global document, innerWidth */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createViteServer } from 'vite';
import { createSqliteD1 } from '../server/storage/d1-sqlite-shim.mjs';
import { createD1BroadcastAudienceStore } from '../server/storage/d1-broadcast-audience-store.mjs';
import { createMessagingBroadcast } from '../server/license-broadcast.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out='artifacts/broadcast-audience-walk'; await mkdir(out,{recursive:true});
const report={scope:'loopback synthetic only; independent server instances; actual SQLite; no live reads/writes/sends',checks:[],errors:[],screenshots:[]};
let db, state;
function reset(){
  db?.close(); db=createSqliteD1(); db.exec(readFileSync(new URL('../migrations/0036_broadcast_audience_walk.sql',import.meta.url),'utf8'));
  state={reads:0,eligibility:0,previews:0,sends:0,fail:false,empty:false};
}
reset();
const session={tenantId:'synthetic-owner',subjectId:'synthetic-uno'};
function service(){return createMessagingBroadcast({sessions:{requireSession:async()=>session},
  audienceStore:createD1BroadcastAudienceStore({db,storageKey:'ab'.repeat(32)}),sessionProof:()=>({id:'s'.repeat(43)}),
  readMessagingOptIn:async()=>true,readLicenseIdentities:async()=>Array.from({length:61},(_,i)=>({id:`license-${String(i).padStart(3,'0')}`,alias:`Synthetic license ${String(i).padStart(3,'0')}`,isBound:true,isLeased:true})),
  readMessagingEligibility:async(_,id)=>{state.eligibility++;return[{unoUserId:session.subjectId,uloUserId:`private-operator-${Number(id.slice(-3))%29}`,isEligible:!state.empty,unoOptedIn:true,uloOptedIn:!state.empty,reason:'THEIR_OPT_IN_REQUIRED',activeLeaseId:'private-lease'}];},
});}
const html='<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from "react";import {createRoot} from "react-dom/client";import {MessageBroadcastPanel} from "/src/components/messages-broadcast.tsx";import "/src/index.css";const noop=()=>{};createRoot(document.getElementById("root")).render(React.createElement(MessageBroadcastPanel,{identity:"synthetic-owner",revision:1,onUnauthorized:noop,onClose:noop}));</script>';
const vite=await createViteServer({cacheDir:`${out}/vite-cache`,server:{host:'127.0.0.1',port:0,strictPort:false},plugins:[{name:'local-broadcast-walk',configureServer(server){server.middlewares.use(async(req,res,next)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/__broadcast_walk_check'){res.setHeader('content-type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;}
  if(!url.pathname.startsWith('/api/')){next();return;}
  res.setHeader('content-type','application/json');
  try{
    if(state.fail)throw {status:503,code:'SYNTHETIC_READ_FAILED'};
    let result;
    if(url.pathname.endsWith('/audience')){state.reads++;result=await service().audience({},url.searchParams);}
    else if(url.pathname.endsWith('/preview')){state.previews++;let body='';for await(const chunk of req)body+=chunk;result=await service().preview({},JSON.parse(body));}
    else {state.sends++;throw new Error('No synthetic dispatch route');}
    res.end(JSON.stringify(result));
  }catch(error){res.statusCode=error.status??503;res.end(JSON.stringify({error:{code:error.code??'SYNTHETIC_DISPATCH_REFUSED'}}));}
});}}]});
let browser;
try{
  await vite.listen();const origin=`http://127.0.0.1:${vite.httpServer.address().port}`;
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  for(const width of [375,768,1280,1440]){
    reset();const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage();page.setDefaultTimeout(20000);
    page.on('pageerror',e=>report.errors.push(String(e)));
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.fallback():route.abort('blockedbyclient'));
    await page.goto(origin+'/__broadcast_walk_check');
    await page.getByText('Audience resolved',{exact:true}).waitFor();
    assert.equal(state.reads,3);assert.equal(state.eligibility,61);assert.match(await page.locator('body').innerText(),/Checked 61 of 61/);
    assert.match(await page.locator('body').innerText(),/29 selected/);report.checks.push(`${width}: every eligible ULO selected automatically across pages`);
    await page.getByLabel('Broadcast message',{exact:true}).fill('Synthetic maintenance notice for exact review.');
    await page.getByRole('button',{name:'Review broadcast',exact:true}).click();
    await page.getByRole('region',{name:'Review broadcast before sending'}).waitFor();
    assert.equal(state.previews,1);assert.equal(state.eligibility,61);assert.match(await page.locator('body').innerText(),/Synthetic maintenance notice for exact review/);
    assert.equal(await page.getByRole('button',{name:'Send broadcast',exact:true}).count(),0);assert.equal(state.sends,0);
    report.checks.push(`${width}: complete snapshot binds exact text; provider delivery stays disabled`);
    const reviewedPath=`${out}/review-${width}.png`;await page.screenshot({path:reviewedPath,fullPage:true});report.screenshots.push(reviewedPath);
    await page.getByRole('button',{name:'Continue to final confirmation',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Confirm broadcast',exact:true});await dialog.waitFor();
    assert.equal(await dialog.getByRole('button',{name:'Delivery unavailable',exact:true}).isDisabled(),true);
    assert.equal(await dialog.getByRole('checkbox').count(),0);assert.equal(state.sends,0);
    await page.keyboard.press('Escape');await page.getByLabel('Broadcast message',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Review broadcast',exact:true}).click();await page.getByRole('region',{name:'Review broadcast before sending'}).waitFor();
    report.checks.push(`${width}: final confirmation explicitly gates delivery; Escape preserves exact draft`);
    await page.getByRole('button',{name:'Refresh audience',exact:true}).click();await page.getByText('Audience resolved',{exact:true}).waitFor();
    assert.equal(await page.getByRole('region',{name:'Review broadcast before sending'}).count(),0);report.checks.push(`${width}: refresh invalidates prior review`);
    state.fail=true;await page.getByRole('button',{name:'Refresh audience',exact:true}).click();await page.getByRole('alert').waitFor();
    assert.equal(await page.getByRole('button',{name:'Review broadcast',exact:true}).isDisabled(),true);
    state.fail=false;await page.getByRole('button',{name:'Retry audience resolution',exact:true}).click();await page.getByText('Audience resolved',{exact:true}).waitFor();
    state.empty=true;await page.getByRole('button',{name:'Refresh audience',exact:true}).click();await page.getByText('Audience resolved',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Review broadcast',exact:true}).isDisabled(),true);assert.equal(state.sends,0);
    report.checks.push(`${width}: failure and empty eligibility block review; retry recovers`);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const path=`${out}/audience-${width}.png`;await page.screenshot({path,fullPage:true});report.screenshots.push(path);
    await context.close();
  }
  assert.equal(report.errors.length,0);
}finally{await browser?.close();await vite.close();db.close();await writeFile(`${out}/report.json`,JSON.stringify(report,null,2)+'\n');}
console.log(JSON.stringify({checks:report.checks.length,errors:report.errors},null,2));
