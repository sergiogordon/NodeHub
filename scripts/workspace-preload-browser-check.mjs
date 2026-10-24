import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const base = process.env.PRELOAD_TEST_URL ?? 'http://127.0.0.1:5181';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('Local fixture only');
const out = process.env.PRELOAD_TEST_OUT ?? '/tmp/nodehub-preload-browser';
mkdirSync(out, {recursive:true});
const browser = await chromium.launch({channel:'chrome', headless:true});
const context = await browser.newContext({viewport:{width:1440,height:1000}});
const page = await context.newPage();
const requests = [], errors = [], results = [];
page.on('request', r => {if (r.url().includes('/api/')) requests.push({url:r.url(), method:r.method()});});
page.on('pageerror', e => errors.push(e.message));
try {
  const warmed = page.waitForResponse(r => r.url().includes('/api/rewards/task-allocations?window=30d') && r.ok());
  await page.goto(base + '/#/overview');
  await page.getByRole('heading', {name:'Overview', exact:true}).first().waitFor();
  // Ready first pages for all four windows prove Tasks warmed without a visit.
  await warmed;
  await page.waitForTimeout(500);
  const cookies = page.getByRole('button', {name:'Continue with essential cookies'});
  if (await cookies.isVisible()) await cookies.click();
  const before = requests.filter(r => /task-report|task-allocations/.test(r.url)).length;
  for (const width of [375,768,1280,1440]) {
    await page.setViewportSize({width,height:1000});
    await page.evaluate(() => {globalThis.location.hash = '#/settings';});
    await page.getByRole('heading', {name:'Settings', exact:true}).first().waitFor();
    const started = performance.now();
    await page.evaluate(() => {globalThis.location.hash = '#/tasks';});
    await page.locator('.tasks-allocation-table tbody tr').filter({has:page.locator('td.tasks-mono')}).first().waitFor();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 500, `warm Tasks took ${elapsed}ms at ${width}px`);
    assert.equal(await page.locator('.tasks-row-skeleton').count(),0);
    await page.screenshot({path:`${out}/tasks-${width}.png`,fullPage:false});
    results.push({width, warmTasksMs:Math.round(elapsed)});
  }
  const routeResults = [];
  for (const [route, heading] of [['overview','Overview'],['nodes','Nodes'],['licenses','Licenses'],['rewards','Rewards'],['trends','Trends'],['insights','Insights'],['license-pass','License Pass'],['messages','Messages'],['bridge','Bridge'],['security','Security'],['settings','Settings'],['account','Account'],['billing','Billing']]) {
    const started = performance.now();
    await page.evaluate(hash => {globalThis.location.hash = hash;}, '#/' + route);
    await page.getByRole('heading', {name:heading, exact:true}).first().waitFor();
    assert.equal(await page.getByText('Loading workspace…', {exact:true}).count(),0);
    routeResults.push({route, shellMs:Math.round(performance.now()-started)});
  }
  const after = requests.filter(r => /task-report|task-allocations/.test(r.url)).length;
  assert.equal(after,before,'warm navigation must not repeat allocation reads');
  assert.equal(requests.filter(r => r.method !== 'GET').length,0,'warming cannot issue commands');
  assert.deepEqual(errors,[]);
  writeFileSync(`${out}/results.json`,JSON.stringify({results,routeResults,taskRequests:after,errors},null,2));
  // Cold-entry case: hold complete totals back while returning provisional rows.
  const cold = await browser.newContext({viewport:{width:1280,height:900}});
  const coldPage = await cold.newPage();
  let release = false;
  await coldPage.route('**/api/rewards/task-*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    if (!release) {
      body.state = 'partial'; body.reason = 'task_report_building';
      body.data = route.request().url().includes('task-allocations') ? {...body.data, state:'building'} : {state:'building', source:'synthetic-fixture', timeZone:'America/Chicago', readRows:2000};
      await new Promise(resolve => setTimeout(resolve,50));
    }
    await route.fulfill({response,json:body});
  });
  const coldStart = performance.now();
  await coldPage.goto(base + '/#/tasks');
  await coldPage.locator('.tasks-allocation-table td.tasks-mono').first().waitFor();
  const coldRowsMs = Math.round(performance.now()-coldStart);
  assert.ok(coldRowsMs < 2000, `cold records took ${coldRowsMs}ms`);
  assert.ok(await coldPage.getByText(/matching records loaded so far/).isVisible());
  assert.equal(await coldPage.getByRole('button',{name:'Export',exact:true}).isEnabled(),false);
  assert.equal(await coldPage.locator('[aria-label="Task summary"]').count(),0,'partial data cannot produce full totals');
  release = true;
  await coldPage.locator('[aria-label="Task summary"]').waitFor();
  await cold.close();
  console.log(JSON.stringify({results,routeResults,coldRowsMs,taskRequests:after,errors}));
} finally {await browser.close();}
