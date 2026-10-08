// Real local BFF/session/D1 gate behind the unchanged rendered owner workspace.
// All identities and upstreams are synthetic; no model or external messaging.
/* global document, innerWidth */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createProbe } from 'node:net';
import { createServer as createViteServer } from 'vite';
import { createHash } from 'node:crypto';
import { knowledgeHarness } from '../server/fixtures/knowledge-harness.mjs';
import { createD1BroadcastCommunityStore } from '../server/storage/d1-broadcast-community-store.mjs';
import { COMMUNITY_DEFAULTS, COMMUNITY_TEMPLATES } from '../server/broadcast-community-policy.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const out = 'artifacts/community-owner-access';
await mkdir(out, { recursive: true });
const probe = createProbe();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + probe.address().port;
await new Promise(resolve => probe.close(resolve));
let h, browser;
const report = { scope: 'Rendered existing UI → real authenticated local BFF → encrypted SQLite D1. Synthetic owner/provider only.', checks: [], errors: [], screenshots: [] };
await writeFile(out + '/harness.tsx', `import React,{useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';import {CommunityManagerWorkspace} from '../../src/components/community-manager';import {MessagesWorkspace} from '../../src/components/messages-workspace';import {DashboardShell} from '../../src/components/dashboard-shell';import {useDashboardPage} from '../../src/lib/navigation';import {connectionPresentation} from '../../src/lib/connection-state';import '../../src/index.css';const noop=()=>{};function Harness(){const active=useDashboardPage();const [session,setSession]=useState(null);useEffect(()=>{fetch('/api/session').then(r=>r.json()).then(r=>setSession(r.data??{}));},[]);const available=session?.communityAvailable===true;return <DashboardShell active={active} communityAvailable={available} connection={connectionPresentation({authenticated:session?.authenticated===true,walletReady:true,checking:false,busy:false})} walletLabel="Synthetic owner" authenticated={session?.authenticated===true} busy={false} loading={!session} onLogout={noop} onConnect={noop} onRefresh={async()=>{}} demoMode={false}>{!session?<p>Loading session</p>:active==='Community Manager'?<CommunityManagerWorkspace available={available} onUnauthorized={noop}/>:<MessagesWorkspace communityAvailable={available} missing={[]} historyContext={{identity:'synthetic-browser',revision:0,onUnauthorized:noop}}/>}</DashboardShell>;}createRoot(document.getElementById('root')!).render(<Harness/>);`);
const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/artifacts/community-owner-access/harness.tsx"></script></body></html>';
const vite = await createViteServer({ cacheDir: out + '/vite-cache', server: { host: '127.0.0.1', port: Number(new URL(base).port), strictPort: true },
  plugins: [{ name: 'real-owner-access-check', configureServer(server) { server.middlewares.use(async (req, res, next) => {
    const url = new URL(req.url, base);
    if (url.pathname === '/__owner_access_check__') { res.setHeader('content-type', 'text/html'); res.end(await server.transformIndexHtml(req.url, html)); return; }
    if (!url.pathname.startsWith('/api/')) { next(); return; }
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const result = await h.call(url.pathname + url.search, req.method === 'POST' ? JSON.parse(raw) : undefined);
      res.statusCode = result.status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(result.body));
    } catch { res.statusCode = 500; res.end(JSON.stringify({ error: { code: 'LOCAL_FIXTURE_FAILED' } })); }
  }); } }] });
const check = async (name, fn) => { await fn(); report.checks.push(name); console.log('PASS ' + name); };
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE ?? '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  for (const width of [375, 768, 1280, 1440]) {
    h?.db.close(); h = await knowledgeHarness({ origin: base, imageGate: false, guideGate: false });
    h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY = '1'; h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = h.tenantId;
    h.env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID = h.tenantId; h.restart();
    const store = createD1BroadcastCommunityStore({ db: h.db, storageKey: 'ab'.repeat(32) });
    const id = createHash('sha256').update('synthetic-browser-review').digest('hex');
    await store.putJob(h.tenantId, { jobId: id, inputHash: id, recipientHash: id, policyRevision: null, contactRevision: null,
      licenseId: 'knowledge-license', leaseId: 'knowledge-lease', conversationId: 'knowledge-conversation', alias: 'Synthetic review',
      state: 'review', reason: 'FRESH_ENROLLMENT', category: 'welcome', body: COMMUNITY_TEMPLATES.welcome, dayKey: 'fixture' }, COMMUNITY_DEFAULTS);
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    const communityReads = [];
    page.on('pageerror', error => report.errors.push(String(error)));
    page.on('request', request => { if (new URL(request.url()).pathname.includes('/broadcast/community')) communityReads.push(request.url()); });
    await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort('blockedbyclient'));
    await page.goto(base + '/__owner_access_check__#/community-manager');
    await check(width + ': exact-owner API decision renders responsive review and labeled settings', async () => {
      const section = page.getByRole('region', { name: 'Community Manager workspace' });
      await section.getByText('All enrolled ULOs included', { exact: true }).waitFor();
      await section.getByRole('button', { name: 'Settings', exact: true }).click();
      assert.equal(await section.getByLabel('Unanswered first message (days)', { exact: true }).inputValue(), '7');
      assert.equal(await section.getByLabel('Second nonresponse pause (days)', { exact: true }).inputValue(), '30');
      assert.equal(await section.locator('input').evaluateAll(nodes => nodes.every(node => node.labels?.length > 0 || node.getAttribute('aria-label'))), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
    await check(width + ': actual owner summary produces Messages unread-review link', async () => {
      await page.goto(base + '/__owner_access_check__#/messages');
      const link = page.getByRole('link', { name: 'Community Manager reviews (1)', exact: true });
      await link.waitFor(); await link.click();
      await page.getByRole('region', { name: 'Community Manager workspace' }).waitFor();
    });
    const screenshot = out + '/owner-review-' + width + '.png';
    await page.screenshot({ path: screenshot, fullPage: true }); report.screenshots.push(screenshot);
    for (const [name, scope, global, expected] of [['wrong tenant', 'acct_' + 'f'.repeat(32), '1', 403], ['malformed scope', '*', '1', 503], ['missing scope', undefined, undefined, 503]]) {
      h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = scope; h.env.NODEHUB_COMMUNITY_REVIEW = global; h.restart();
      communityReads.length = 0; await page.goto(base + '/__owner_access_check__#/community-manager'); await page.reload();
      await check(width + ': ' + name + ' hides controls and rejects direct API', async () => {
        await page.getByRole('heading', { name: 'Owner access required', exact: true }).waitFor();
        assert.equal(await page.getByRole('region', { name: 'Community Manager workspace' }).count(), 0);
        assert.equal(communityReads.length, 0);
        if (width < 1024) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
        assert.equal(await page.getByRole('link', { name: 'Community Manager', exact: true }).count(), 0);
        const response = await page.request.get(base + '/api/licenses/messaging/broadcast/community');
        assert.equal(response.status(), expected);
      });
    }
    h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = h.tenantId; h.env.NODEHUB_COMMUNITY_REVIEW = undefined; h.restart();
    await h.db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(h.tenantId).run();
    await page.goto(base + '/__owner_access_check__#/community-manager'); await page.reload();
    await check(width + ': revoked owner session cannot regain review access', async () => {
      await page.getByRole('heading', { name: 'Owner access required', exact: true }).waitFor();
      assert.equal((await page.request.get(base + '/api/licenses/messaging/broadcast/community')).status(), 401);
    });
    assert.equal(h.state.calls.length, 0); await context.close();
  }
  assert.equal(report.errors.length, 0);
} finally { await browser?.close(); await vite.close(); h?.db.close(); await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n'); }
