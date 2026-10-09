// Actual PublicEntry and App at authoritative beta/production hostnames.
// Every browser request is intercepted and forwarded to a loopback Vite server;
// API responses and browser wallet presence are test-only transport fixtures.
/* global document, innerWidth, window */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { createServer as createViteServer } from 'vite';
const pw = process.env.PW_MODULE ?? 'playwright';
const { chromium } = await import(isAbsolute(pw) ? pathToFileURL(pw).href : pw);
const out = process.env.NODEHUB_BETA_ENTRY_EVIDENCE ?? 'artifacts/beta-public-entry';
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const loopback = `http://127.0.0.1:${port}`;
const hosts = ['beta.unetworknodes.io', 'manage.unetworknodes.io'];
const report = { scope: 'Actual browser hostname and production PublicEntry/App with test-only signed-out API responses; every HTTP request forwarded to loopback', checks: [], layouts: [], browserErrors: [], externalRequests: [], apiRequests: [] };
let vite, browser;
try {
  vite = await createViteServer({ cacheDir: `${out}/vite-cache`, server: { host: '127.0.0.1', port, strictPort: true, allowedHosts: hosts, hmr: false } });
  await vite.listen();
  browser = await chromium.launch({ headless: true, ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? 'chrome' }),
    args: ['--host-resolver-rules=MAP beta.unetworknodes.io 127.0.0.1, MAP manage.unetworknodes.io 127.0.0.1'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => { window.ethereum = { request: async ({ method }) => method === 'eth_accounts' ? [] : method === 'eth_chainId' ? '0x1' : Promise.reject(Error('TEST_WALLET_ACTION_FORBIDDEN')) }; });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!hosts.includes(url.hostname) || url.port !== String(port) || url.protocol !== 'http:') {
      report.externalRequests.push(url.href); return route.abort('blockedbyclient');
    }
    if (url.pathname.startsWith('/api/')) {
      report.apiRequests.push({ host: url.hostname, path: url.pathname, method: route.request().method() });
      if (url.pathname === '/api/session') return route.fulfill({ status: 200, json: { version: 1, data: { authenticated: false, source: 'unetwork', walletAddress: null, chainId: null, expiresAt: null } } });
      if (url.pathname === '/api/reference/bridge-config') return route.fulfill({ status: 200, json: { version: 1, state: 'ok', data: { chains: [], assets: [], swapPairs: [] }, missing: [] } });
      return route.fulfill({ status: 404, json: { error: { code: 'TEST_API_ACTION_FORBIDDEN' } } });
    }
    const response = await route.fetch({ url: loopback + url.pathname + url.search, maxRedirects: 0 });
    return route.fulfill({ response });
  });
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.browserErrors.push(error.message));
  const beta = `http://${hosts[0]}:${port}`, production = `http://${hosts[1]}:${port}`;
  await page.goto(beta + '/');
  assert.equal(new URL(page.url()).hostname, hosts[0]);
  await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Connect wallet & sign in', exact: true }).waitFor();
  assert.equal(await page.locator('.landing-page, .landing-capture').count(), 0);
  assert.equal(await page.getByRole('button', { name: /^(Explore the demo|Open the demo|Enter Demo)$/ }).count(), 0);
  assert.equal(await page.getByRole('navigation', { name: 'Public navigation' }).count(), 0);
  report.checks.push('Private beta bare root uses actual hostname, opens real wallet sign-in and offers no public landing/demo CTA or synthetic capture');
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Beta sign-in overflow at ${width}`);
    await page.screenshot({ path: `${out}/beta-sign-in-${width}.png`, fullPage: true });
    report.layouts.push({ host: 'beta', width, overflow: false });
  }
  await page.goto(beta + '/#/overview');
  await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Enter Demo', exact: true }).count(), 0);
  report.checks.push('Explicit beta workspace hash also retains honest real sign-in without demo entry');
  for (const [path, heading] of [['/terms', 'Terms for using NodeHub'], ['/privacy', 'How NodeHub handles information']]) {
    await page.goto(beta + path);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Legal navigation' }).count(), 1);
    assert.equal(await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).count(), 0);
    await page.getByRole('link', { name: 'Return home', exact: true }).click();
    await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).waitFor();
  }
  await page.goto(beta + '/missing-entry-path');
  await page.getByRole('heading', { name: 'We couldn’t find that page.', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Return to NodeHub home', exact: true }).click();
  await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).waitFor();
  report.checks.push('Private beta terms, privacy and not-found routes remain intact; every return-home link returns to real sign-in');
  await page.goto(production + '/');
  assert.equal(new URL(page.url()).hostname, hosts[1]);
  await page.getByRole('button', { name: 'Explore the demo', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Open the demo', exact: true }).count(), 1);
  assert.equal(await page.getByRole('navigation', { name: 'Public navigation' }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: 'Connect your wallet', exact: true }).count(), 0);
  await page.screenshot({ path: `${out}/production-landing-1440.png`, fullPage: true });
  report.checks.push('Production bare root preserves existing public landing and demo CTAs; no demo clicked or demo API requested');
  await page.goto(production + '/terms'); await page.getByRole('heading', { name: 'Terms for using NodeHub', exact: true }).waitFor();
  await page.goto(production + '/privacy'); await page.getByRole('heading', { name: 'How NodeHub handles information', exact: true }).waitFor();
  report.checks.push('Production legal routes remain intact');
  assert.ok(report.apiRequests.every(request => request.method === 'GET' && ['/api/session', '/api/reference/bridge-config'].includes(request.path)), JSON.stringify(report.apiRequests));
  assert.deepEqual(report.externalRequests, []); assert.deepEqual(report.browserErrors, []);
  console.log(`PASS: ${report.checks.length} public-entry checks, ${report.layouts.length} beta responsive widths, zero external requests, auth actions, demo requests or browser errors`);
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2) + '\n');
  await browser?.close(); await vite?.close();
}
