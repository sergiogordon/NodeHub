// Controlled local UI/BFF/SQLite acceptance. External inference and sends mocked.
/* global document, innerWidth */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createServer as createViteServer } from "vite";
import { knowledgeHarness } from "../server/fixtures/knowledge-harness.mjs";
const { chromium } = await import(
  pathToFileURL(
    process.env.PW_MODULE ??
      `${process.cwd()}/.browser-tools/node_modules/playwright/index.mjs`,
  ).href
);
const out = 'artifacts/luna-knowledge-editor';
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const h = await knowledgeHarness({ origin, guideGate: true, imageGate: false });
h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.restart();
// Generation remains disabled: no key setup, consent or provider activation.
const bff = createServer((req, res) => h.handler()(req, res));
await new Promise((resolve) => bff.listen(0, "127.0.0.1", resolve));
let vite;
const testPage = async (_req, res) => {
  res.setHeader(
    "set-cookie",
    h.state.cookie
      .split("; ")
      .filter((c) => c.startsWith("nodehub"))
      .map((c) => `${c}; Path=/; HttpOnly; SameSite=Lax`),
  );
  res.setHeader("content-type", "text/html");
  res.end(
    await vite.transformIndexHtml(
      "/knowledge-test",
      `<html><head><title>Local Luna knowledge acceptance</title></head><body><div id="root"></div><script type="module">import React from 'react';import{createRoot}from'react-dom/client';import{LunaKnowledge}from'/src/components/luna-knowledge.tsx';import'/src/index.css';createRoot(document.getElementById('root')).render(React.createElement('main',{className:'mx-auto max-w-4xl p-4'},React.createElement(LunaKnowledge)));</script></body></html>`,
    ),
  );
};
vite = await createViteServer({
  plugins: [
    {
      name: "knowledge-local-test",
      configureServer(server) {
        server.middlewares.use("/knowledge-test", testPage);
      },
    },
  ],
  cacheDir: `${process.cwd()}/.browser-tools/node_modules/.vite-luna-editor`,
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${bff.address().port}`,
        changeOrigin: false,
      },
    },
  },
});
// Mount the real Settings → Luna components with the production stylesheet.
// Synthetic auth cookies are issued only by this loopback test server.
const report = {
  scope: 'local production text-only Luna components, authenticated BFF and SQLite; generation disabled and zero extraction/model calls',
  checks: [],
  layouts: [],
  browserErrors: [],
};
let browser;
try {
  await vite.listen();
  const ready = await fetch(origin + "/knowledge-test", {
    signal: AbortSignal.timeout(45000),
  });
  assert.equal(ready.status, 200);
  await ready.text();
  browser = await chromium.launch({
    ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? "chrome" }),
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => report.browserErrors.push(e.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.fallback()
      : route.abort("blockedbyclient"),
  );
  await context.addCookies(
    h.state.cookie.split("; ").map((c) => ({
      name: c.split("=")[0],
      value: c.slice(c.indexOf("=") + 1),
      url: origin,
    })),
  );
  await page.goto(origin + "/knowledge-test", {
    waitUntil: "commit",
    timeout: 45000,
  });
  await page
    .getByLabel("Editable draft", { exact: true })
    .waitFor({ timeout: 90000 });
  const section = page.locator('section[aria-labelledby="luna-knowledge-title"]');
  const editor = section.getByLabel('Editable draft', { exact: true });
  const question = section.getByLabel('Sample support question');
  const preview = () => section.getByRole('button', { name: 'Preview sample reply', exact: true });
  const publish = section.getByRole('button', { name: 'Publish Reviewed Knowledge', exact: true });
  const routePath = '/api/settings/luna/knowledge';
  const guidance = 'uGrid production-test data is priced at 2 USD per GB consumed and reported monthly. The net split is unclear. The exact payment day is unconfirmed.';
  const save = async text => {
    await editor.fill(text);
    await section.getByRole('button', { name: 'Save draft', exact: true }).click();
    await section.getByText('Draft saved. Review sources and preview before publishing.').waitFor();
  };
  await save(guidance + '\nThe uGrid split is 45/55.');
  assert.equal(await section.locator('input[type="checkbox"]').count(), 0);
  assert.equal(await publish.isEnabled(), false);
  await section.getByText(/Edit and save this draft before publishing/).waitFor();
  await question.fill('When will you group pay out?');
  await preview().click();
  await section.getByText('Local draft guidance', { exact: true }).waitFor();
  await section.getByText(guidance, { exact: true }).waitFor();
  assert.doesNotMatch(await section.locator('[role="status"]').filter({ hasText: 'Local draft guidance' }).innerText(), /45\/55/);
  report.checks.push('Three flagged issues: zero review checkboxes; hard numeric split blocks publication with an explanation, while safe local payout preview remains available');

  await save(guidance);
  assert.equal(await publish.isEnabled(), true);
  await question.fill('uGrid payout');
  await preview().click();
  await section.getByText('Local draft guidance', { exact: true }).waitFor();
  await question.fill('connection');
  assert.equal(await section.getByText('Local draft guidance', { exact: true }).count(), 0);
  await question.fill('uGrid payout');
  await editor.fill(guidance + ' Unsaved.');
  assert.equal(await preview().isEnabled(), false);
  assert.equal(await publish.isEnabled(), false);
  await section.getByRole('button', { name: 'Refresh knowledge' }).click();
  await section.getByText(/Your unsaved text is preserved/).waitFor();
  assert.equal(await editor.inputValue(), guidance + ' Unsaved.');
  await editor.fill(guidance);
  report.checks.push('Changed question clears preview; unsaved text disables preview/publication and survives refresh');

  // A late canceled response must not restore stale guidance.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const delayed = async route => { began(); await gate; await route.fulfill({ status: 200, json: { ok: true, data: { reply: 'Canceled stale preview', mode: 'local policy preview', sourceIds: [], issues: [] } } }).catch(() => {}); };
  await page.route('**/knowledge/preview', delayed);
  await preview().click();
  await started;
  await section.getByRole('button', { name: 'Cancel preview' }).click();
  release();
  await section.getByText('Preview canceled. Your saved draft is unchanged.').waitFor();
  await page.unroute('**/knowledge/preview', delayed);
  await preview().click();
  await section.getByText('Local draft guidance', { exact: true }).waitFor();
  assert.equal(await section.getByText('Canceled stale preview').count(), 0);
  report.checks.push('Canceled delayed preview cannot replace a subsequent current preview');

  const failure = route => route.fulfill({ status: 503, json: { ok: false, error: { code: 'KNOWLEDGE_STORAGE_UNAVAILABLE' } } });
  await page.route('**/knowledge/preview', failure);
  await preview().click();
  await section.getByRole('button', { name: 'Retry preview', exact: true }).waitFor();
  await page.unroute('**/knowledge/preview', failure);
  await section.getByRole('button', { name: 'Retry preview', exact: true }).click();
  await section.getByText('Local draft guidance', { exact: true }).waitFor();
  assert.equal(await section.getByRole('alert').count(), 0);
  report.checks.push('Failed local preview has a dedicated working retry and clears the error');

  // Preserve the exact publication key through an uncertain HTTP response.
  const uncertain = async route => {
    const body = route.request().postDataJSON();
    if (body?.action !== 'publish') return route.fallback();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ status: 503, json: { ok: false, error: { code: 'KNOWLEDGE_STORAGE_UNAVAILABLE' } } });
  };
  await page.route('**/knowledge', uncertain);
  await publish.click();
  await section.getByRole('button', { name: 'Retry last request' }).waitFor();
  await page.unroute('**/knowledge', uncertain);
  await section.getByRole('button', { name: 'Retry last request' }).click();
  await section.getByText('Publication updated. New replies will use the current snapshot.').waitFor();
  const live = (await h.call(routePath)).body.data;
  assert.equal(live.history.length, 1);
  assert.equal(live.active.text, guidance);
  assert.ok(live.active.policies[0].sourceId);
  assert.ok(live.active.policies[0].evidenceSourceIds.length);
  assert.equal((await h.call('/api/settings/luna')).body.data.enabled, false);
  assert.equal(h.state.calls.length, 0);
  await page.reload();
  await editor.waitFor();
  assert.equal(await editor.inputValue(), guidance);
  assert.equal(await publish.count(), 0);
  report.checks.push('Single deliberate publish with disabled generation; uncertain-response retry creates one audited revision; source provenance/private text survive reload; zero model calls');

  await save(guidance);
  const current = (await h.call(routePath)).body.data;
  const newer = guidance + '\nContact the owner for source clarification.';
  assert.equal((await h.call(routePath, { action: 'save', revision: current.revision, text: newer })).status, 200);
  await question.fill('uGrid payout');
  await preview().click();
  await section.getByRole('alert').filter({ hasText: /changed in another request/ }).waitFor();
  await publish.click();
  await section.getByRole('alert').filter({ hasText: /changed in another request/ }).waitFor();
  assert.equal((await h.call(routePath)).body.data.history.length, 1);
  await section.getByRole('button', { name: 'Refresh knowledge' }).click();
  await page.waitForFunction(text => document.querySelector('#luna-knowledge-text')?.value === text, newer);
  await preview().click();
  await section.getByText('Local draft guidance', { exact: true }).waitFor();
  report.checks.push('Stale saved draft cannot preview or publish; explicit refresh compares the new revision and enables a current preview');

  let pollReads = 0;
  const runningJob = async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    pollReads++;
    const response = await route.fetch(), body = await response.json();
    body.data.jobs = [{ id: 'synthetic-running-import', state: 'running', imageAvailable: false }];
    await route.fulfill({ response, json: body });
  };
  await page.route('**/knowledge', runningJob);
  await section.getByRole('button', { name: 'Refresh knowledge' }).click();
  await section.getByText('Import: running', { exact: true }).waitFor();
  let resume, start;
  const resumeGate = new Promise(resolve => { resume = resolve; });
  const previewStarted = new Promise(resolve => { start = resolve; });
  const slowPreview = async route => { const response = await route.fetch(); start(); await resumeGate; await route.fulfill({ response }); };
  await page.route('**/knowledge/preview', slowPreview);
  await preview().click();
  await previewStarted;
  const beforePolls = pollReads;
  const saved = (await h.call(routePath)).body.data;
  const polled = newer + '\nReview current account evidence.';
  await h.call(routePath, { action: 'save', revision: saved.revision, text: polled });
  await page.waitForTimeout(1700);
  assert.equal(pollReads, beforePolls, 'Polling must pause during a delayed preview');
  resume();
  await page.unroute('**/knowledge/preview', slowPreview);
  await page.waitForFunction(text => document.querySelector('#luna-knowledge-text')?.value === text, polled);
  assert.equal(await section.getByText('Local draft guidance', { exact: true }).count(), 0);
  assert.equal(await section.getByRole('button', { name: 'Retry last request' }).count(), 0);
  await page.unroute('**/knowledge', runningJob);
  await section.getByRole('button', { name: 'Refresh knowledge' }).click();
  await section.getByText('Import: running', { exact: true }).waitFor({ state: 'detached' });
  report.checks.push('Delayed preview pauses import polling; resumed polling replaces the revision and clears old preview/retry state');

  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `overflow ${width}`);
    assert.equal(await section.locator('input[type="checkbox"]').count(), 0);
    const box = await publish.boundingBox();
    assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: `${out}/knowledge-editor-${width}.png`, fullPage: true });
    report.layouts.push(width);
  }
  assert.equal((await h.call(routePath, undefined, { cookie: '' })).status, 401);
  assert.equal((await h.call(routePath + '/preview', { revision: null, question: 'uGrid' }, { requestOrigin: 'https://foreign.invalid' })).status, 403);
  const other = await knowledgeHarness({ db: h.db, origin, subject: 'other-private-owner', imageGate: false });
  assert.equal((await other.call(routePath)).body.data.draft, null);
  assert.equal((await other.call(routePath)).body.data.active, null);
  report.checks.push('Real BFF denies signed-out and foreign-origin reads; separate authenticated owner receives no private knowledge');
  assert.deepEqual(report.browserErrors, []);
  console.log(`PASS ${report.checks.length} editor workflows; ${report.layouts.length} responsive widths; zero paid provider calls`);
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  await browser?.close();
  await vite?.close();
  await new Promise(resolve => bff.close(resolve));
  h.db.close();
}
