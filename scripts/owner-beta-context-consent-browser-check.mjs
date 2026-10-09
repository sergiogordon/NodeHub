// Real beta consent component/client; synthetic HTTP on loopback, no live actions.
/* global document */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'vite';
import { BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH } from '../server/owner-beta-context-consent.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out = process.env.CONTEXT_BROWSER_OUT ?? '../context-72h-consent-browser';
await mkdir(out,{recursive:true});
const report={scope:'real component/client with synthetic loopback-only HTTP; zero provider calls, sends, credentials or live writes',checks:[],errors:[]};
const html='<main style="max-width:960px;margin:24px auto;padding:16px"><div id="root"></div></main><script type="module">import React from "react";import {createRoot} from "react-dom/client";import {OwnerBetaLunaStatus} from "/src/components/owner-beta-luna-status.tsx";import "/src/index.css";createRoot(document.getElementById("root")).render(React.createElement(OwnerBetaLunaStatus));</script>';
const vite=await createServer({cacheDir:`${out}/vite-cache`,server:{host:'127.0.0.1',port:0},plugins:[{name:'beta-consent-harness',configureServer(server){server.middlewares.use('/__consent',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__consent',html));});}}]});
let browser;
try{
 await vite.listen();const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
 browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const width of [375,768,1280,1440]){
  const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage();page.setDefaultTimeout(10000);
  let consent={available:true,accepted:false,decision:null,revision:null,acceptedAt:null,disclosure:{...BETA_CONTEXT_DISCLOSURE,hash:BETA_CONTEXT_DISCLOSURE_HASH}},testing={paused:true,revision:null,expiresAt:null};const writes=[];
  page.on('pageerror',error=>report.errors.push(String(error)));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());if(url.origin!==base)return route.abort('blockedbyclient');
   if(!url.pathname.startsWith('/api/'))return route.fallback();
   const body=request.postDataJSON();if(body)writes.push({path:url.pathname,body});
   if(url.pathname==='/api/owner-beta/status')return route.fulfill({json:{version:1,route:url.pathname,state:'ok',data:{contextConsent:consent,testing,enabled:consent.accepted,keyConfigured:true,usedRuns:13,remainingRuns:37,terms:{maxRuns:50,maxDailyRuns:10,reservedUsdPerRun:0.1,totalReservationUsd:5},settingsRevision:'synthetic-settings',canonicalKnowledgeRevision:'synthetic-canonical',privateBetaKnowledgeRevision:'synthetic-beta',schedulerConnected:false}}});
   if(url.pathname==='/api/owner-beta/context-consent'){
    assert.deepEqual(Object.keys(body).sort(),['decision','disclosureHash','disclosureVersion','expectedRevision','mutationId']);assert.equal(body.disclosureHash,BETA_CONTEXT_DISCLOSURE_HASH);assert.equal(body.expectedRevision,consent.revision);
    consent={...consent,accepted:body.decision==='accept',decision:body.decision==='accept'?'accepted':'revoked',revision:randomUUID(),acceptedAt:body.decision==='accept'?new Date().toISOString():null};
    return route.fulfill({json:{version:1,route:url.pathname,state:'ok',data:consent}});
   }
   if(url.pathname==='/api/owner-beta/testing'){testing={paused:body.paused,revision:randomUUID(),expiresAt:body.paused?null:new Date(Date.now()+3600000).toISOString()};return route.fulfill({json:{version:1,route:url.pathname,state:'ok',data:testing}});}
   throw Error('Unexpected API route '+url.pathname);
  });
  const check=async(name,task)=>{await task();report.checks.push(`${width}: ${name}`);};
  await page.goto(base+'/__consent');
  await check('fresh scope requires explicit review; OCR testing independent',async()=>{await page.getByRole('button',{name:'Accept 72-hour beta scope',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Accept 72-hour beta scope',exact:true}).isEnabled(),false);assert.equal(await page.getByRole('button',{name:'Start 1-hour test session',exact:true}).isEnabled(),true);assert.equal(writes.length,0);});
  await page.getByText('Review beta disclosure',{exact:true}).click();
  await check('full disclosure and missing consent layout',async()=>{assert.equal(await page.getByText(BETA_CONTEXT_DISCLOSURE.text,{exact:true}).isVisible(),true);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1),false);await page.screenshot({path:`${out}/pending-${width}.png`,fullPage:true});});
  await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Accept 72-hour beta scope',exact:true}).click();
  await check('accept changes scope only; paused remains paused',async()=>{await page.getByRole('button',{name:'Revoke 72-hour beta consent',exact:true}).waitFor();assert.equal(testing.paused,true);assert.equal(writes.length,1);assert.equal(writes[0].path,'/api/owner-beta/context-consent');await page.screenshot({path:`${out}/accepted-${width}.png`,fullPage:true});});
  await page.getByRole('button',{name:'Revoke 72-hour beta consent',exact:true}).click();
  await check('revoke clears approval and does not change OCR test scope',async()=>{await page.getByRole('button',{name:'Accept 72-hour beta scope',exact:true}).waitFor();assert.equal(await page.getByRole('checkbox').isChecked(),false);assert.equal(writes.length,2);assert.equal(testing.paused,true);await page.screenshot({path:`${out}/revoked-${width}.png`,fullPage:true});});
  await page.getByRole('button',{name:'Start 1-hour test session',exact:true}).click();
  await check('testing can start without AI scope and pause always available',async()=>{await page.getByRole('button',{name:'Pause beta drafting',exact:true}).waitFor();assert.equal(consent.accepted,false);assert.equal(writes.at(-1).path,'/api/owner-beta/testing');});
  await page.getByRole('button',{name:'Pause beta drafting',exact:true}).click();await page.getByRole('button',{name:'Start 1-hour test session',exact:true}).waitFor();
  consent={...consent,available:false,accepted:false,decision:null,revision:null,acceptedAt:null};await page.getByRole('button',{name:'Refresh status',exact:true}).click();
  await check('missing schema honest blocker; no acceptance action',async()=>{await page.getByText('Beta consent storage is unavailable. New 72-hour generation is blocked.',{exact:true}).waitFor();assert.equal(await page.getByRole('checkbox').count(),0);assert.equal(await page.getByRole('button',{name:'Start 1-hour test session',exact:true}).isEnabled(),true);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1),false);await page.screenshot({path:`${out}/unavailable-${width}.png`,fullPage:true});});
  await context.close();
 }
 assert.deepEqual(report.errors,[]);
}finally{await browser?.close();await vite.close();await writeFile(`${out}/report.json`,JSON.stringify(report,null,2));}
console.log(JSON.stringify({checks:report.checks.length,errors:report.errors.length}));
