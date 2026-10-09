// Loopback-only browser → real BFF → encrypted SQLite D1 → pure synthetic reducers.
// No live provider, recipient, wallet, production data or remote deployment is used.
/* global document, window, requestAnimationFrame, innerWidth */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { knowledgeHarness } from '../server/fixtures/knowledge-harness.mjs';
import { createBffRequestHandler } from '../server/bff.mjs';
import { createD1BetaWorkflowTestStore } from '../server/storage/d1-beta-workflow-test-store.mjs';

const pw = process.env.PW_MODULE ?? 'playwright';
const { chromium } = await import(isAbsolute(pw) ? pathToFileURL(pw).href : pw);
const out = process.env.NODEHUB_BETA_TEST_EVIDENCE ?? 'artifacts/beta-workflows';
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const h = await knowledgeHarness({ origin, subject: 'synthetic-beta-browser-owner' });
const env = { ...h.env, NODEHUB_RELEASE_CHANNEL: 'beta', SUPPORT_ASSIST_SELF_SERVICE: '0' };
const report = { evidence: 'Local authenticated real BFF, committed migrations, encrypted SQLite D1 and synthetic reducers only', checks: [], layouts: [], browserErrors: [], externalRequests: [], providerRequestsDuringWorkflows: [] };
let handler = createBffRequestHandler({ env, upstreamFetch: async (...args) => {
  report.providerRequestsDuringWorkflows.push(new URL(args[0]).pathname);
  return h.upstreamFetch(...args);
} });
let delayRead = true, releaseRead, readStarted;
const firstReadStarted = new Promise(resolve => { readStarted = resolve; });
const firstReadRelease = new Promise(resolve => { releaseRead = resolve; });
const bff = createServer(async (req, res) => {
  if (req.url === '/api/beta/workflow-tests' && req.method === 'GET' && delayRead) {
    delayRead = false; readStarted(); await firstReadRelease;
  }
  return handler(req, res);
});
await new Promise(resolve => bff.listen(0, '127.0.0.1', resolve));
let vite, browser;
const state = async () => createD1BetaWorkflowTestStore({ db: h.db, storageKey: env.NODEHUB_STORAGE_KEY }).load(h.tenantId);
try {
  vite = await createViteServer({
    plugins: [{ name: 'local-beta-workflow-ui', configureServer(server) {
      server.middlewares.use('/workflow-test', async (_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(await vite.transformIndexHtml('/workflow-test', `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local NodeHub beta workflow test</title></head><body><div id="root"></div><script type="module">import React from 'react';import{createRoot}from'react-dom/client';import{BetaTestingWorkspace}from'/src/components/beta-testing-workspace.tsx';import{SettingsPages}from'/src/components/settings-pages.tsx';import'/src/index.css';const unauthorized=()=>{document.getElementById('session-status').textContent='Synthetic session expired'};const params=new URLSearchParams(location.search);const session={authenticated:true,source:'unetwork',walletAddress:'0x0000000000000000000000000000000000000001',chainId:1,expiresAt:null,betaTestingAvailable:params.get('beta')!=='0'};document.documentElement.dataset.theme=params.get('theme')||'dark';createRoot(document.getElementById('root')).render(React.createElement('main',{className:'mx-auto max-w-6xl p-4 sm:p-6'},React.createElement('h1',{className:'text-2xl font-semibold mb-6'},'NodeHub · Private beta'),React.createElement('p',{id:'session-status',role:'status'}),params.has('settings')?React.createElement(SettingsPages,{session,identity:'synthetic',theme:'dark',onToggleTheme:()=>{},accent:'#00ad73',onAccentColorChange:()=>{},onAccentColorReset:()=>{},onUnauthorized:unauthorized,leasePreferences:null}):React.createElement(BetaTestingWorkspace,{onUnauthorized:unauthorized})));</script></body></html>`));
      });
    } }],
    cacheDir: `${out}/vite-cache`,
    server: { host: '127.0.0.1', port, strictPort: true, proxy: { '/api': { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } },
  });
  await vite.listen();
  browser = await chromium.launch({ headless: true, ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? 'chrome' }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, reducedMotion: 'reduce' });
  await context.addCookies(h.state.cookie.split('; ').map(cookie => ({ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: origin, httpOnly: true, sameSite: 'Lax' })));
  const page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.browserErrors.push(error.message));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.fallback() : (report.externalRequests.push(route.request().url()), route.abort('blockedbyclient')));
  const button = name => page.getByRole('button', { name, exact: true });
  const settled = async () => page.waitForFunction(() => ![...document.querySelectorAll('[role="status"]')].some(node => node.textContent?.trim() === 'Saving synthetic test state…'));
  const click = async name => { await button(name).click(); await settled(); };
  const saved = async predicate => { await assertEventually(async () => predicate(await state())); };
  async function assertEventually(check) {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
    assert.fail('Expected saved synthetic state did not appear');
  }
  const tab = async name => { await click(name); };
  await page.goto(origin + '/workflow-test'); await firstReadStarted;
  await page.getByRole('status').filter({ hasText: 'Loading beta tests…' }).waitFor();
  assert.equal(await button('Plan synthetic audience').count(), 0);
  releaseRead(); await button('Plan synthetic audience').waitFor();
  report.checks.push('Initial loading has no actionable stale state; authenticated real BFF loads empty synthetic state');

  await button('Plan synthetic audience').focus();
  assert.equal(await button('Plan synthetic audience').evaluate(node => document.activeElement === node), true);
  await button('Plan synthetic audience').press('Enter'); await saved(s => s.community.drafts.length === 2); await settled();
  assert.equal((await state()).community.plan.filter(row => row.reason === 'READY').length, 2);
  const protections = label => page.getByRole('region', { name: 'Synthetic recipient protections' }).locator('li').filter({ hasText: label });
  const draft = label => page.getByRole('region', { name: 'Synthetic draft review' }).locator('li').filter({ hasText: label });
  assert.equal(await protections('Synthetic stop request').getByLabel('Mute', { exact: true }).isEnabled(), false);
  await draft('Synthetic new enrollee').getByRole('button', { name: 'Approve test draft', exact: true }).click(); await saved(s => s.community.drafts[0].status === 'approved'); await settled();
  await protections('Synthetic new enrollee').getByLabel('Mute', { exact: true }).click(); await saved(s => s.community.recipients[0].muted); await settled();
  assert.equal(await draft('Synthetic new enrollee').getByRole('button', { name: 'Simulate delivery', exact: true }).isEnabled(), false);
  await protections('Synthetic new enrollee').getByLabel('Mute', { exact: true }).click(); await saved(s => !s.community.recipients[0].muted); await settled();
  await protections('Synthetic new enrollee').getByLabel('Support hold', { exact: true }).click(); await saved(s => s.community.recipients[0].supportHold); await settled();
  assert.equal(await draft('Synthetic new enrollee').getByRole('button', { name: 'Simulate delivery', exact: true }).isEnabled(), false);
  await protections('Synthetic new enrollee').getByLabel('Support hold', { exact: true }).click(); await saved(s => !s.community.recipients[0].supportHold); await settled();
  await draft('Synthetic new enrollee').getByRole('button', { name: 'Simulate failure', exact: true }).click(); await saved(s => s.community.drafts[0].status === 'failed'); await settled();
  assert.equal((await state()).community.receipts.length, 0);
  const deliveryRequest = page.waitForRequest(req => req.url().endsWith('/api/beta/workflow-tests') && req.method() === 'POST');
  await draft('Synthetic new enrollee').getByRole('button', { name: 'Simulate delivery', exact: true }).click();
  const delivery = (await deliveryRequest).postDataJSON(); await saved(s => s.community.receipts.length === 1); await settled();
  const deliveryRevision = (await state()).revision;
  const replay = await context.request.post(origin + '/api/beta/workflow-tests', { headers: { origin }, data: delivery });
  assert.equal(replay.status(), 200); assert.equal((await replay.json()).data.revision, deliveryRevision);
  assert.equal((await state()).community.receipts.length, 1);
  await draft('Synthetic engaged member').getByRole('button', { name: 'Approve test draft', exact: true }).click(); await saved(s => s.community.drafts[1].status === 'approved'); await settled();
  await draft('Synthetic engaged member').getByRole('button', { name: 'Simulate unknown result', exact: true }).click(); await saved(s => s.community.drafts[1].status === 'unknown'); await settled();
  assert.equal(await draft('Synthetic engaged member').getByRole('button').count(), 0);
  await click('Plan synthetic audience');
  assert.equal((await state()).community.plan.find(row => row.recipientId === 'synthetic-welcome').reason, 'COOLDOWN');
  assert.equal((await state()).community.plan.find(row => row.recipientId === 'synthetic-engaged').reason, 'UNKNOWN_DELIVERY_HOLD');
  await click('Advance test time 72 hours'); await click('Plan synthetic audience');
  assert.equal((await state()).community.drafts.length, 4);
  report.checks.push('Keyboard planning, two eligible drafts, sticky stop, rechecked mute/support hold, known failure retry, one idempotent receipt, unknown hold and 72-hour cooldown');

  await tab('Scheduled triage');
  assert.equal(await button('Opt into test schedule').isEnabled(), false);
  await click('Run manual test'); assert.equal((await state()).triage.runs.at(-1).status, 'paused');
  assert.equal(await button('Retry latest test run').isEnabled(), false);
  await click('Reconnect test owner'); await click('Retry latest test run');
  assert.equal((await state()).triage.runs.at(-1).status, 'completed');
  await click('Opt into test schedule'); await click('Advance test clock 12 hours');
  await page.getByLabel('Test triage discovery outcome').selectOption('partial'); await click('Execute due test slot');
  assert.equal((await state()).triage.runs.at(-1).evaluatedCount, 2);
  assert.equal(await button('Execute due test slot').isEnabled(), false);
  await page.getByText('One synthetic conversation was not evaluated.', { exact: false }).waitFor();
  await page.getByLabel('Test triage discovery outcome').selectOption('complete'); await click('Retry latest test run');
  assert.equal((await state()).triage.runs.at(-1).evaluatedCount, 3);
  await click('Simulate expiry'); await click('Run manual test');
  assert.equal((await state()).triage.runs.at(-1).status, 'paused');
  assert.equal(await button('Retry latest test run').isEnabled(), false);
  await click('Reconnect test owner'); await page.getByLabel('Test triage discovery outcome').selectOption('failure'); await click('Run manual test');
  assert.equal((await state()).triage.runs.at(-1).status, 'failed'); assert.equal((await state()).triage.runs.at(-1).evaluatedCount, 0);
  await page.getByLabel('Test triage discovery outcome').selectOption('complete'); await click('Retry latest test run');
  assert.equal((await state()).triage.runs.at(-1).retryCount, 1);
  report.checks.push('Disconnected/expired runs pause, explicit reconnect/enrollment, due slot once, honest partial/failure coverage and explicit successful retry');

  await tab('Reward verification');
  assert.equal(await button('Prepare mock draft').isEnabled(), false);
  await click('Run mock review');
  assert.equal((await state()).rewards.records.filter(row => row.result === 'unknown').length, 3);
  assert.equal((await state()).rewards.providerSemanticsVerified, false);
  await click('Review for investigation'); await click('Prepare mock draft');
  assert.equal((await state()).rewards.draft.recipient, 'support@example.invalid');
  await click('Record mock draft review'); await page.getByText('Mock draft reviewed. Nothing was sent.', { exact: true }).waitFor();
  await click('Simulate provisional revision');
  assert.equal(await button('Record mock draft review').isEnabled(), false);
  await click('Run mock review again');
  assert.equal((await state()).rewards.cases[0].state, 'mock_recovered'); assert.equal((await state()).rewards.draft.state, 'stale');
  assert.equal(await button('Prepare mock draft').isEnabled(), false);
  report.checks.push('Unverified provider warning, missing/attribution/pending unknown, reviewed fixed-recipient mock draft and later provisional evidence invalidates it without settlement claim');

  for (const theme of ['dark', 'light']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const width of [375, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 1050 });
      for (const [module, label] of [['community', 'Community delivery'], ['triage', 'Scheduled triage'], ['rewards', 'Reward verification']]) {
        await tab(label);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const geometry = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1, missingLabels: [...document.querySelectorAll('input, select')].filter(input => !input.getAttribute('aria-label') && !input.closest('label')).length }));
        assert.equal(geometry.overflow, false, `${module} ${theme} ${width} overflow`); assert.equal(geometry.missingLabels, 0);
        await page.screenshot({ path: `${out}/${module}-${theme}-${width}.png`, fullPage: true });
        report.layouts.push({ module, theme, width, ...geometry });
      }
    }
  }
  report.checks.push('All three populated workflows fit four required widths in both themes with labelled controls and reduced motion');
  await page.reload(); await button('Plan synthetic audience').waitFor(); await tab('Reward verification'); await button('Run mock review again').waitFor();
  const afterReload = await state();
  assert.equal(afterReload.community.receipts.length, 1); assert.equal(afterReload.rewards.draft.state, 'stale');
  report.checks.push('Browser reload and fresh encrypted-store instance preserve all three account workflows');

  await tab('Community delivery');
  // Another real BFF writer changes the revision while this browser retains its earlier state.
  const beforeStale = await state();
  assert.equal((await context.request.post(origin + '/api/beta/workflow-tests', { headers: { origin }, data: { module: 'rewards', command: { action: 'reset' }, expectedRevision: beforeStale.revision, mutationId: 'synthetic-other-tab-reset' } })).status(), 200);
  await click('Plan synthetic audience');
  await page.getByRole('alert').filter({ hasText: 'Another tab changed the test state.' }).waitFor();
  assert.equal(await button('Retry the same test request').count(), 0);
  assert.equal(await page.getByRole('status').filter({ hasText: 'Synthetic audience planned.' }).count(), 0, 'Refused action must not report a successful child notice');
  await click('Refresh saved tests');
  assert.equal((await state()).rewards.runCount, 0);
  report.checks.push('Real concurrent revision change returns 409; no unsafe retry offered and refresh updates cross-module state');

  let intercepted = false, interruptedCommand;
  await page.route('**/api/beta/workflow-tests', async route => {
    if (intercepted || route.request().method() !== 'POST') return route.fallback();
    intercepted = true; interruptedCommand = route.request().postDataJSON();
    const response = await route.fetch(); assert.equal(response.status(), 200);
    await route.abort('failed'); // Saved successfully, but deliberately lose only the response.
  });
  await click('Advance test time 72 hours');
  await page.getByRole('alert').filter({ hasText: 'The test response was interrupted.' }).waitFor();
  assert.equal(await page.getByRole('status').filter({ hasText: 'Test time advanced by 72 hours.' }).count(), 0, 'Unknown action must not report a successful child notice');
  assert.equal(await page.getByRole('status').filter({ hasText: 'Saving synthetic test action…' }).count(), 0, 'Retry lock must not claim an active save');
  assert.equal((await state()).community.clockOffsetMs, 144 * 3_600_000);
  assert.equal(await button('Plan synthetic audience').isEnabled(), false);
  const unknownRevision = (await state()).revision;
  const retryRequest = page.waitForRequest(req => req.url().endsWith('/api/beta/workflow-tests') && req.method() === 'POST');
  await click('Retry the same test request');
  assert.deepEqual((await retryRequest).postDataJSON(), interruptedCommand);
  assert.equal((await state()).revision, unknownRevision);
  assert.equal((await state()).community.clockOffsetMs, 144 * 3_600_000);
  await page.unroute('**/api/beta/workflow-tests');
  report.checks.push('Saved-but-lost response blocks new actions and retries identical mutation id/body without repeating the action');

  let releaseSave, saveStarted;
  const saving = new Promise(resolve => { saveStarted = resolve; });
  const releaseSaving = new Promise(resolve => { releaseSave = resolve; });
  await page.route('**/api/beta/workflow-tests', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    saveStarted(); await releaseSaving; return route.fallback();
  });
  await button('Reset this synthetic workflow').click(); await saving;
  await page.getByRole('status').filter({ hasText: 'Saving synthetic test state…' }).waitFor();
  assert.equal(await button('Scheduled triage').isEnabled(), false);
  assert.equal(await button('Refresh saved tests').isEnabled(), false);
  releaseSave(); await settled(); await page.unroute('**/api/beta/workflow-tests');
  report.checks.push('Pending save exposes live loading status and locks navigation/refresh/actions until persisted result arrives');

  await page.goto(origin + '/workflow-test?settings=1#/settings/scheduled-automation');
  await page.getByRole('heading', { name: 'Scheduled triage test', exact: true }).waitFor();
  assert.equal(await page.locator('#settings-page-title').evaluate(node => document.activeElement === node), true);
  await button('Scheduled triage').focus(); await page.keyboard.press('Tab');
  assert.equal(await button('Reward verification').evaluate(node => document.activeElement === node), true);
  report.checks.push('Settings beta session mounts triage simulation with heading focus and keyboard tab order');
  await page.goto(origin + '/workflow-test?settings=1&beta=0#/settings/scheduled-automation');
  await page.locator('.automation-workspace').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Beta workflow testing', exact: true }).count(), 0);
  assert.equal(await page.getByRole('navigation', { name: 'Beta test workflows' }).count(), 0);
  report.checks.push('Production session flag keeps existing automation page and exposes no beta workflow navigation');

  handler = createBffRequestHandler({ env, upstreamFetch: h.upstreamFetch });
  await page.goto(origin + '/workflow-test'); await button('Plan synthetic audience').waitFor();
  report.checks.push('Fresh BFF instance reads preserved SQLite-encrypted workflow state');
  const before401 = await state();
  await context.clearCookies(); await click('Plan synthetic audience');
  await page.getByRole('alert').filter({ hasText: 'Your session expired.' }).waitFor();
  await page.getByText('Synthetic session expired', { exact: true }).waitFor();
  assert.equal(await button('Plan synthetic audience').count(), 0);
  assert.equal((await state()).revision, before401.revision);
  report.checks.push('Actual revoked browser session receives 401, clears workflow controls and makes no state write');
  const encrypted = await h.db.prepare('SELECT state_enc FROM beta_workflow_tests WHERE account_id = ?').bind(h.tenantId).first();
  assert.match(encrypted.state_enc, /^v1\./); assert.ok(!encrypted.state_enc.includes('synthetic'));
  const secondId = 'acct_' + '22'.repeat(16);
  await h.db.prepare('INSERT INTO accounts (id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(secondId, 'synthetic-second-subject', '0x0000000000000000000000000000000000000002', 'pilot', '2026-10-08T00:00:00.000Z', '2026-10-08T00:00:00.000Z').run();
  const second = await createD1BetaWorkflowTestStore({ db: h.db, storageKey: env.NODEHUB_STORAGE_KEY }).load(secondId);
  assert.equal(second.revision, 0); assert.equal(second.community.receipts.length, 0);
  report.checks.push('Ciphertext contains no fixture plaintext and a second synthetic account starts isolated');
  // Fixture authentication may revalidate auth/user; workflow reducers must never invoke other providers.
  assert.ok(report.providerRequestsDuringWorkflows.every(path => path === '/auth/v1/user'), JSON.stringify(report.providerRequestsDuringWorkflows));
  assert.deepEqual(report.browserErrors, []); assert.deepEqual(report.externalRequests, []);
  console.log(`PASS: ${report.checks.length} integrated beta browser flows, ${report.layouts.length} responsive layouts, zero external requests/browser errors`);
} finally {
  releaseRead?.();
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2) + '\n');
  await browser?.close(); await vite?.close(); await new Promise(resolve => bff.close(resolve)); h.db.close();
}
