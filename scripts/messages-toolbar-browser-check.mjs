/* global document, Node */
// Loopback-only real components + fixture BFF. No credentials, provider calls or sends.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createViteServer } from 'vite';
import { createBffServer } from '../server/bff.mjs';
import { ACCOUNT_DISCLOSURE } from '../src/lib/account-disclosure.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out='artifacts/messages-toolbar';await mkdir(out,{recursive:true});
const report={scope:'loopback mocks and fixture BFF only',checks:[],failures:[],browserErrors:[]};
const html='<div id="root" style="max-width:1280px;margin:auto;padding:20px"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import{MessagesWorkspace}from"/src/components/messages-workspace.tsx";import{AccountAcceptance}from"/src/components/account-acceptance.tsx";import"/src/index.css";createRoot(document.getElementById("root")).render(React.createElement(AccountAcceptance,{onUnauthorized:()=>{}},React.createElement(MessagesWorkspace,{missing:[],historyContext:{identity:"local-mock-owner",revision:1,onUnauthorized:()=>{}}})));</script>';
let browser,vite;
const bff=createBffServer({env:{},config:{mode:'fixture',demoSessionEnabled:true,allowedOrigins:['http://127.0.0.1']}});await new Promise(resolve=>bff.listen(0,'127.0.0.1',resolve));
try{
 vite=await createViteServer({cacheDir:out+'/vite-cache',server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target:`http://127.0.0.1:${bff.address().port}`,changeOrigin:false}}},plugins:[{name:'messages-toolbar-harness',configureServer(server){server.middlewares.use('/__toolbar',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__toolbar',html));});}}]});await vite.listen();
 const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
 browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const width of[375,768,1280,1440]){
  const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage();page.setDefaultTimeout(15000);let available=true,privacyWrites=0,liveMutations=0,inboxReads=0;
  page.on('pageerror',error=>report.browserErrors.push(String(error)));
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!==base)return route.abort('blockedbyclient');
   if(url.pathname.includes('/send/')||url.pathname.includes('/support/runs')||url.pathname.includes('/ocr/')){liveMutations++;return route.abort('blockedbyclient');}
   if(url.pathname==='/api/account/acceptance'){
    if(route.request().method()==='POST')privacyWrites++;
    return route.fulfill({json:{ok:true,data:{...ACCOUNT_DISCLOSURE,scope:'local-fixture-account',revision:'fixture-revision',current:true,googleAccepted:true,decision:'accepted',acceptedAt:'2026-10-09T00:00:00Z'}}});
   }
   if(url.pathname==='/api/licenses/messaging/draft-batch')return route.fulfill({json:{ok:true,data:{available,batch:null,run:null}}});
   if(url.pathname==='/api/licenses/messaging/inbox')inboxReads++;
   return route.fallback();
  });
  const check=async(name,task)=>{await task();report.checks.push(`${width}: ${name}`);console.log(`PASS ${width}: ${name}`);};
  await page.goto(base+'/__toolbar');await page.getByRole('button',{name:'Draft and review unread',exact:true}).waitFor();await page.getByText(/Last 7 days loaded/).waitFor();
  await check('compact actions and explanation precede conversation list; no overflow',async()=>{
   const result=await page.evaluate(()=>{const title=document.querySelector('.message-inbox-header'),toolbar=document.querySelector('.message-action-toolbar'),list=document.querySelector('.message-inbox-split'),footer=document.querySelector('.account-privacy-footer'),workspace=document.querySelector('.messages-workspace');return{titleAbove:title.getBoundingClientRect().bottom<=toolbar.getBoundingClientRect().top,toolbarAbove:toolbar.getBoundingClientRect().bottom<=list.getBoundingClientRect().top,adjacent:toolbar.parentElement.nextElementSibling?.matches("p.message-coverage-note") && toolbar.parentElement.nextElementSibling.nextElementSibling===list,footerAfter:!!(workspace.compareDocumentPosition(footer)&Node.DOCUMENT_POSITION_FOLLOWING),overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth};});
   assert.deepEqual(result,{titleAbove:true,toolbarAbove:true,adjacent:true,footerAfter:true,overflow:false});
   await page.screenshot({path:`${out}/toolbar-${width}.png`,fullPage:true});
  });
  await check('refresh and all manual actions stay accessible',async()=>{
   const actions=page.getByRole('group',{name:'Messages actions'});assert.equal(await actions.getByRole('button').count(),4);
   await actions.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByText(/Last 7 days loaded/).waitFor();assert.ok(inboxReads>=2);
   await actions.getByRole('button',{name:'Draft and review unread',exact:true}).click();await page.getByRole('region',{name:'Saved draft review batch'}).waitFor();await page.getByRole('button',{name:'Back to inbox',exact:true}).click();await actions.waitFor();
  });
  await check('keyboard broadcast close returns focus to toolbar trigger',async()=>{
   const button=page.getByRole('button',{name:'New broadcast',exact:true});await button.focus();await page.keyboard.press('Enter');await page.getByRole('heading',{name:'Broadcast to ULOs',exact:true}).waitFor();
   await page.getByRole('button',{name:'Back to messages',exact:true}).click();assert.equal(await button.evaluate(node=>node===document.activeElement),true);
  });
  await check('footer privacy trigger opens existing controls and restores keyboard focus without consent writes',async()=>{
   const trigger=page.getByRole('button',{name:'Terms and privacy',exact:true});await trigger.focus();await page.keyboard.press('Enter');await page.getByRole('heading',{name:'NodeHub terms and privacy',exact:true}).waitFor();
   assert.equal(await page.locator('[aria-labelledby="account-privacy-title"]').evaluate(node=>node===document.activeElement),true);
   assert.equal(await page.getByRole('link',{name:'Terms & conditions',exact:true}).getAttribute('href'),'/terms');assert.equal(await page.getByRole('link',{name:'Privacy policy',exact:true}).getAttribute('href'),'/privacy#google-ocr');
   await page.getByRole('button',{name:'Close terms and privacy',exact:true}).click();assert.equal(await trigger.evaluate(node=>node===document.activeElement),true);assert.equal(privacyWrites,0);
  });
  await check('incomplete empty scan stays explicit and retry produces a checked draft queue',async()=>{
   let incomplete=true;
   await page.route('**/api/licenses/messaging/scan',route=>route.fulfill({json:{version:1,ok:true,data:{
    run:{tenantId:'synthetic',runId:'scan-toolbar',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),state:incomplete?'partial':'completed',coverage:{state:incomplete?'partial':'complete'},candidateCount:incomplete?0:1,processedCount:incomplete?0:1,failureCount:0},items:[]
   }}}));
   await page.getByRole('button',{name:'Scan unread conversations',exact:true}).click();
   await page.getByText('No active conversations found yet · provider coverage incomplete.',{exact:true}).waitFor();
   assert.doesNotMatch(await page.locator('body').innerText(),/0\/0|all unread pages checked|Scan completed/);
   assert.equal(await page.getByRole('button',{name:'Retry scan',exact:true}).isEnabled(),true);
   incomplete=false;await page.getByRole('button',{name:'Retry scan',exact:true}).click();
   await page.getByText('1 conversations checked · all unread pages checked.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Retry scan',exact:true}).count(),0);
  });
  await check('default unavailable gate preserves legacy preparation action',async()=>{available=false;await page.reload();await page.getByText(/Last 7 days loaded/).waitFor();assert.equal(await page.getByRole('button',{name:'Draft and review unread',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Scan unread conversations',exact:true}).isEnabled(),true);assert.equal(liveMutations,0);});
  await context.close();
 }
}catch(error){report.failures.push(String(error));throw error;}
finally{await browser?.close();await vite?.close();await new Promise(resolve=>bff.close(resolve));await writeFile(out+'/report.json',JSON.stringify(report,null,2)+'\n');}
assert.equal(report.browserErrors.length,0);console.log(JSON.stringify({checks:report.checks.length,failures:report.failures,browserErrors:report.browserErrors}));
