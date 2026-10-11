// Real components and batch service; all API/provider responses mocked on loopback.
/* global document */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createViteServer } from 'vite';
import { createMessageDraftBatchApi } from '../server/message-draft-batch-api.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out = 'artifacts/message-draft-batch'; await mkdir(out, { recursive: true });
const stamp = new Date().toISOString();
const report = { scope: 'loopback only; real UI/client/batch service; mock native runs; no provider calls or sends', checks: [], failures: [], browserErrors: [] };
const harnessHtml = '<div id="root" class="messages-workspace"></div><script type="module">import React from "react";import {createRoot} from "react-dom/client";import {MessageDraftBatch} from "/src/components/message-draft-batch.tsx";import "/src/index.css";import "/src/components/messages-workspace.css";createRoot(document.getElementById("root")).render(React.createElement(MessageDraftBatch,{history:{identity:"local-mock-owner",revision:1,onUnauthorized:()=>{}},entryRequestId:"local-mock-entry",onSent:()=>{},onClose:()=>{document.getElementById("root").textContent="Back to inbox"}}));</script>';
const vite = await createViteServer({ cacheDir: `${out}/vite-cache`, server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{ name: 'local-batch-harness', configureServer(server) {
  server.middlewares.use('/__message_batch_check', async (_req, res) => { res.setHeader('Content-Type', 'text/html');res.end(await server.transformIndexHtml('/__message_batch_check', harnessHtml)); });
} }] });
let browser;
try {
  await vite.listen(); const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  for (const width of [375, 768, 1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } }), page = await context.newPage(); page.setDefaultTimeout(10000);
    page.on('pageerror', e => report.browserErrors.push(String(e)));
    const session = { tenantId: 'local_tenant', subjectId: 'local_owner' }, runs = new Map(); let generated = 0, feedback = 0, sends = 0, lostSend = false, dispatchGate = null, entered = null, readGate = null, readEntered = null, paused = false;
    const candidates = Array.from({length: 6}, (_, i) => ({ licenseId: `license_${i}`, conversationId: `conversation_${i}`, alias: `Synthetic operator ${i}` }));
    const newest = new Map(candidates.map(row => [row.conversationId, `inbound_${row.conversationId}`]));
    const reference = id => 'threadref-' + (Number(id.split('_').at(-1)) + 1).toString(16).padStart(40, '0');
    const api = createMessageDraftBatchApi({ available: () => true, ownerBeta: { available: false }, assertSession: () => {}, assertDrafting: () => { if (paused) throw {code:'OWNER_BETA_PAUSED',status:423}; },
      liveData: {
        readUnreadMessagingConversationPage: async (_, { afterId }) => ({ candidates: afterId ? candidates.slice(4) : candidates.slice(0,4), nextCursor: afterId ? null : 'conversation_3' }),
        readOwnedMessagingTarget: async (_, row) => ({ ...row, leaseId: 'lease', eligibility: { isEligible: true, uloUserId: 'customer' } }),
        readMessagingConversation: async (_, row) => ({ conversation: { id: row.conversationId, licenseId: row.licenseId, leaseId: 'lease', unoUserId: session.subjectId, uloUserId: 'customer' }, messages: [{ id: newest.get(row.conversationId), body: 'Synthetic inbound question', senderUserId: 'customer', sentAt: stamp }] }),
      },
      supportRuns: {
        async create(input) {
          if (entered) entered(); if (dispatchGate) await dispatchGate;
          let run = [...runs.values()].find(row => row.key === input.idempotencyKey);
          if (run) return run;
          generated++;
          run = { runId: `run_${generated}`, key: input.idempotencyKey, scopeId: reference(input.conversationId), conversationRef: reference(input.conversationId), licenseId: input.licenseId, latestMessageId: input.expectedLatestMessageId, unansweredMessageIds: [input.expectedLatestMessageId], availability: 'generated', customerDraft: 'Synthetic grounded draft for review.', historyPartial: false, reviewReasons: ['operator_review'], deliveryPermission: 'manual_send', summary: 'Prepared mock reply', reason: null, decision: null, finalReply: null, approvedAt: null, copiedAt: null, verifiedSentAt: null, parentRunId: null, provenance: null, createdAt: stamp, updatedAt: stamp };
          runs.set(run.runId, run); return run;
        },
        get: async ({runId}) => runs.get(runId),
      },
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()); if (url.origin !== base) return route.abort('blockedbyclient');
      if (!url.pathname.startsWith('/api/')) return route.fallback();
      const method = route.request().method(), body = method === 'POST' ? JSON.parse(route.request().postData() || '{}') : null;
      try {
        if (url.pathname.endsWith('/draft-batch')) {
          const data = method === 'GET' ? await api.read(session, url.searchParams) : await api.command(session, body);
          if (method === 'GET' && url.searchParams.has('itemId') && readGate) { const gate=readGate;readGate=null;readEntered();await gate; }
          return route.fulfill({ json: { version: 1, ok: true, data } });
        }
        if (url.pathname === '/api/licenses/messaging') {
          const id = url.searchParams.get('licenseId'), conversationId = id.replace('license_', 'conversation_');
          return route.fulfill({ json: { version: 1, ok: true, route: '/api/licenses/messaging', state: 'ok', sources: [], data: { source: 'synthetic-fixture', sendingEnabled: true, deliveryUnconfirmed: lostSend, replyAssist: {mode:'model',provider:'synthetic',model:'mock'}, licenseId:id, conversationRef:reference(conversationId), draftScope:reference(conversationId), alias:candidates.find(row=>row.licenseId===id).alias, lease:{startAt:stamp,endAt:stamp}, eligibility:{isEligible:true,reason:'OK',myOptedIn:true,theirOptedIn:true}, conversation:{createdAt:stamp,updatedAt:stamp,isArchived:false,myOptIn:true,theirOptIn:true,hasMore:false,unreadCount:1,messages:[{id:newest.get(conversationId),body:'Synthetic question',sentAt:stamp,readAt:null,isMine:false,readState:'unread'}]}, fetchedAt:stamp } } });
        }
        if (url.pathname.endsWith('/feedback')) {
          feedback++; const run = runs.get(url.pathname.split('/').at(-2));
          if (newest.get(run.licenseId.replace('license_', 'conversation_')) !== run.latestMessageId) throw {code:'SUPPORT_RUN_STALE_INPUT',status:409};
          Object.assign(run,{approvedAt:stamp,decision:body.decision,finalReply:body.finalReply});return route.fulfill({json:{version:1,ok:true,data:run}});
        }
        if (url.pathname.endsWith('/send/preview')) return route.fulfill({json:{version:1,ok:true,state:'preview',licenseId:body.licenseId,alias:'Mock owner',messageLength:body.body.length,draftScope:reference(body.licenseId.replace('license_','conversation_')),latestMessageId:newest.get(body.licenseId.replace('license_','conversation_')),confirmationId:'a'.repeat(43),expiresAt:stamp,confirmationRequired:true,readbackRequired:true,liveAccepted:true}});
        if (url.pathname.endsWith('/send/confirm')) { sends++; if (lostSend) return route.abort('blockedbyclient'); const run=[...runs.values()].find(row=>row.approvedAt);run.verifiedSentAt=stamp;return route.fulfill({json:{version:1,ok:true,state:'verified',licenseId:run.licenseId,messageId:'mock_sent',sentAt:stamp,checkedAt:stamp}}); }
        return route.fulfill({json:{version:1,ok:true,data:null}});
      } catch(e) { return route.fulfill({status:e.status??503,json:{version:1,ok:false,error:{code:e.code??'MOCK_FAILURE'}}}); }
    });
    const check = async (name, task) => { try { await task(); report.checks.push(`${width}: ${name}`); console.log(`PASS ${width}: ${name}`); } catch(e) { report.failures.push({width,name,error:String(e)}); console.log(`FAIL ${width}: ${name}: ${e}`); throw e; } };
    await page.goto(base+'/__message_batch_check');
    await check('bounded cursor walk and reload do not generate again', async () => {
      await page.getByText(/Batch completed.*maximum 4/).waitFor();assert.equal(generated,4);
      await page.locator('textarea.message-composer-input').waitFor();
      await page.reload();await page.getByText(/Batch completed.*maximum 4/).waitFor();assert.equal(generated,4);
    });
    await check('review edit approval and send are distinct; edit invalidates approval', async () => {
      await page.getByRole('button',{name:/Synthetic operator 0/}).click(); const editor=page.locator('textarea.message-composer-input'); await editor.waitFor();await editor.fill('Edited synthetic reply.');
      assert.equal(await page.getByRole('button',{name:'Send',exact:true}).isEnabled(),false);
      await page.getByRole('button',{name:'Approve draft',exact:true}).click();await page.getByRole('button',{name:'Approved',exact:true}).waitFor();assert.equal(feedback,1);assert.equal(sends,0);
      await editor.fill('Final synthetic edit.');assert.equal(await page.getByRole('button',{name:'Send',exact:true}).isEnabled(),false);
      await page.getByRole('button',{name:'Approve draft',exact:true}).click();await page.getByRole('button',{name:'Approved',exact:true}).waitFor();
      await page.getByRole('button',{name:'Next draft',exact:true}).click();await page.getByText('Synthetic operator 1',{exact:false}).first().waitFor();
      await page.reload();await page.getByRole('button',{name:/Synthetic operator 0/}).click();await editor.waitFor();await page.waitForFunction(()=>document.querySelector('textarea.message-composer-input')?.value==='Final synthetic edit.');assert.equal(await editor.inputValue(),'Final synthetic edit.');
    });
    await check('empty edit survives immediate reload', async () => {
      const editor=page.locator('textarea.message-composer-input');await editor.fill('');await page.reload();await page.getByRole('button',{name:/Synthetic operator 0/}).click();await editor.waitFor();await page.waitForFunction(()=>document.querySelector('textarea.message-composer-input')?.value==='');assert.equal(await editor.inputValue(),'');
    });
    await check('new inbound discards stale draft and navigation remains available', async () => {
      newest.set('conversation_0','new_customer_reply');await page.getByText('Conversation details',{exact:true}).click();await page.getByRole('button',{name:'Refresh conversation',exact:true}).click();await page.getByText(/newer reply invalidated/).waitFor();
      await page.getByRole('button',{name:'Next draft',exact:true}).click();await page.locator('textarea.message-composer-input').waitFor();
      await page.waitForFunction(()=>document.querySelector('textarea.message-composer-input')?.value.includes('Synthetic grounded'));assert.match(await page.locator('textarea.message-composer-input').inputValue(),/Synthetic grounded/);
    });
    await check('mock uncertain send does not retry or allow next', async () => {
      await page.getByRole('button',{name:'Approve draft',exact:true}).click();await page.getByRole('button',{name:'Approved',exact:true}).waitFor();lostSend=true;
      await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByText(/Do not retry automatically/).waitFor();assert.equal(sends,1);assert.equal(await page.getByRole('button',{name:'Next draft',exact:true}).isEnabled(),false);
    });
    await check('responsive layout fits viewport', async () => { assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);await page.screenshot({path:`${out}/review-${width}.png`,fullPage:true}); });
    await check('cancel in-flight dispatch retains result and reload never resumes', async () => {
      lostSend=false;await page.reload();await page.getByText(/Batch completed/).waitFor();
      let release;dispatchGate=new Promise(resolve=>{release=resolve});const started=new Promise(resolve=>{entered=resolve});
      await page.getByRole('button',{name:'Draft new unread queue',exact:true}).click();await started;
      await page.getByRole('button',{name:'Cancel remaining',exact:true}).click();await page.getByText(/Batch cancelled/).waitFor();release();dispatchGate=null;entered=null;
      await page.getByRole('button',{name:'Draft new unread queue',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('button')?.closest('[aria-busy=true]'));
      await page.getByRole('button',{name:'Refresh saved status',exact:true}).click();const count=generated;await page.reload();await page.getByText(/Batch cancelled/).waitFor();assert.equal(generated,count);assert.ok((await api.read(session,new URLSearchParams())).batch.items.some(item=>item.runId));
    });
    await check('late old selection cannot replace a new batch', async () => {
      let release;readGate=new Promise(resolve=>{release=resolve});const started=new Promise(resolve=>{readEntered=resolve});
      await page.getByRole('button',{name:/Synthetic operator 0/}).click();await started;
      candidates[0].alias='New queue operator';await page.getByRole('button',{name:'Draft new unread queue',exact:true}).click();await page.getByText(/Batch completed.*maximum 4/).waitFor();
      await page.getByRole('button',{name:/New queue operator/}).waitFor();
      const lateResponse=page.waitForResponse(response=>response.url().includes('draft-batch?itemId='));release();await lateResponse;
      assert.ok(await page.getByRole('button',{name:/New queue operator/}).isVisible());assert.ok(await page.getByText(/Batch completed.*maximum 4/).isVisible());
    });
    await check('deliberate beta pause blocks new work without hiding saved drafts or dispatching', async () => {
      paused=true;const before=generated;
      await page.getByRole('button',{name:'Draft new unread queue',exact:true}).click();await page.getByRole('alert').waitFor();
      assert.match(await page.getByRole('alert').innerText(),/paused/);assert.equal(generated,before);
      await page.reload();await page.locator('textarea.message-composer-input').waitFor();assert.equal(generated,before);
      assert.equal(sends,1); // The earlier simulated uncertain transport; no live sends exist.
    });
    await context.close();
  }
} finally { if(browser)await browser.close();await vite.close();await writeFile(`${out}/report.json`,JSON.stringify(report,null,2)+'\n'); }
console.log(JSON.stringify({checks:report.checks.length,failures:report.failures,browserErrors:report.browserErrors},null,2));
assert.equal(report.failures.length,0);assert.equal(report.browserErrors.length,0);
