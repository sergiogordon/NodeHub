// Controlled local UI/BFF/SQLite acceptance. External inference and sends mocked.
/* global document, innerWidth, window */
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
const out = 'artifacts/overview-periods';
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
      "/overview-test",
      `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local Overview periods acceptance</title></head><body><div id="root"></div><script type="module">
import React,{useState,useEffect,useMemo} from 'react';import{createRoot}from'react-dom/client';import{Overview}from'/src/components/overview-dashboard.tsx';import{DailyAllocationsContext}from'/src/components/daily-allocations-provider.tsx';import{useDashboardLayouts}from'/src/lib/dashboard-layouts.ts';import'/src/index.css';
const noop=()=>{};const day=i=>new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate())-i*86400000).toISOString().slice(0,10);
function Harness(){const [options,setOptions]=useState({days:200,phase:'none',metricValue:1000000,scope:'synthetic-owner',gaps:false});useEffect(()=>{window.__overviewOptions=patch=>setOptions(s=>({...s,...patch}));},[]);
const layouts=useDashboardLayouts(options.scope,false,true,noop);
const daily=useMemo(()=>Array.from({length:options.days},(_,i)=>({date:day(i),amountMicros:String(options.metricValue)})).filter((_,i)=>!options.gaps||!(i>=35&&i<49)),[options.days,options.metricValue,options.gaps]);
const allocationDays=Array.from({length:31},(_,i)=>({date:day(30-i),totalMicros:'2000000',unlockedMicros:'2000000',pendingMicros:'0',licenseCount:i%4+1}));
const resource=options.phase==='none'?null:{identity:options.scope,data:options.phase==='ready'?{daily:allocationDays,coverage:{firstDate:day(30),lastDate:day(0),fetchedAt:new Date().toISOString()},licensesOnly:false}:null,loading:options.phase==='loading',error:options.phase==='error'?'Synthetic failure':null,partial:false,missing:[]};
const summary={balanceMicros:'0',pendingMicros:'0',recordedMicros:'0',rewardWindows:{todayMicros:'1000000',thisWeekMicros:'7000000',last7DaysMicros:'7000000'},daily,withdrawals:[],licenseSummary:{totalLicensesCount:4,boundLicensesCount:4,leasedLicensesCount:4},bridge:{transitAssetCount:0}};
return React.createElement(DailyAllocationsContext.Provider,{value:{resource,refresh:()=>setOptions(s=>({...s,phase:'ready'}))}},React.createElement('main',{className:'mx-auto max-w-7xl p-4'},React.createElement(Overview,{data:summary,missing:options.phase==='unavailable'?['rewards.daily-statistics']:[],layouts,identity:'signed-out',scopeKey:options.scope})));}createRoot(document.getElementById('root')).render(React.createElement(Harness));</script></body></html>`,
    ),
  );
};
vite = await createViteServer({
  plugins: [
    {
      name: "knowledge-local-test",
      configureServer(server) {
        server.middlewares.use("/overview-test", testPage);
      },
    },
  ],
  cacheDir: `${process.cwd()}/.browser-tools/node_modules/.vite-overview-periods`,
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
  scope: 'real Overview component and layout hook with authenticated BFF/SQLite autosave; synthetic complete daily histories and allocation loading/error fixtures; zero inference',
  checks: [],
  layouts: [],
  browserErrors: [],
};
let browser;
try {
  await vite.listen();
  const ready = await fetch(origin + "/overview-test", {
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
  await page.goto(origin + "/overview-test", {
    waitUntil: "commit",
    timeout: 45000,
  });
  const chart = page.locator('.chart-panel-overview');
  const periods = chart.getByRole('group', { name: 'Overview chart period', exact: true });
  await periods.waitFor({timeout:90000});
  await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
  const waitSaved = async range => page.waitForFunction(async expected => {
    const body=await(await fetch('/api/dashboard-layouts')).json();
    return body.data?.config?.dashboards[0]?.widgets.find(w=>w.type==='reward-history')?.range===expected;
  }, range);
  const choose = async (label,value) => {
    await periods.getByRole('button',{name:label,exact:true}).click();
    await waitSaved(value);
    await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
    assert.equal(await periods.getByRole('button',{name:label,exact:true}).getAttribute('aria-pressed'),'true');
  };
  assert.equal(await periods.getByRole('button',{name:'7D',exact:true}).getAttribute('aria-pressed'),'true');
  for (const [label,value,total,points] of [['7D','7D','$7.00',7],['30D','30D','$30.00',30],['90D','90D','$90.00',90],['All time','All','$200.00',null]]) {
    await choose(label,value);
    assert.ok((await chart.innerText()).includes(total));
    const count=await chart.locator('[data-chart-day]').count();
    if(points)assert.equal(count,points);else assert.ok(count>=28&&count<=30);
    if(value==='All')await chart.getByText(/Provider retention is not verified as lifetime coverage/).waitFor();
  }
  report.checks.push('7D/30D/90D/All time select the full inclusive UTC windows, exact totals and honest returned-history coverage; long history uses weekly presentation');

  await periods.getByRole('button',{name:'30D',exact:true}).click();
  await periods.getByRole('button',{name:'90D',exact:true}).click();
  await periods.getByRole('button',{name:'7D',exact:true}).click();
  await waitSaved('7D');
  await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
  assert.ok((await chart.innerText()).includes('$7.00'));
  await page.reload();await periods.waitFor();
  await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
  await page.waitForFunction(()=>document.querySelector('[aria-label="Overview chart period"] button[aria-pressed="true"]')?.textContent==='7D');
  assert.equal(await periods.getByRole('button',{name:'7D',exact:true}).getAttribute('aria-pressed'),'true');
  await choose('30D','30D');
  await page.goto(origin+'/overview-test?back-test=1');
  await periods.waitFor();
  await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
  await page.goBack();await periods.waitFor();
  await page.waitForFunction(()=>document.querySelector('.dashboard-save-status')?.textContent==='Saved');
  await page.waitForFunction(()=>document.querySelector('[aria-label="Overview chart period"] button[aria-pressed="true"]')?.textContent==='30D');
  assert.equal(await periods.getByRole('button',{name:'30D',exact:true}).getAttribute('aria-pressed'),'true');
  report.checks.push('Fast switching coalesces through existing guarded autosave; final selection survives reload and browser back without manual metric editing');

  await page.evaluate(()=>window.__overviewOptions({phase:'loading'}));
  await chart.getByText('Loading license counts…').waitFor();
  await choose('All time','All');
  assert.ok((await chart.innerText()).includes('$200.00'));
  await page.evaluate(()=>window.__overviewOptions({phase:'ready'}));
  // Recent allocations carry $2/day and override only their31covered days.
  // The169older statistics days must remain instead of shrinking to31days.
  await chart.getByText(/Weekly rewards/).waitFor();
  assert.ok((await chart.innerText()).includes('$231.00'));
  await chart.getByRole('group',{name:'Chart metric'}).getByRole('button',{name:'Licenses',exact:true}).click();
  await chart.getByText(/Peak recorded daily licenses/).first().waitFor();
  const newest=chart.locator('[data-chart-day]').last();
  assert.match(await newest.getAttribute('aria-label'),/Peak recorded daily earning licenses/);
  await newest.focus();await page.keyboard.press('Enter');
  await chart.locator('.chart-readout').getByText('Peak recorded daily licenses',{exact:true}).waitFor();
  await chart.getByRole('group',{name:'Chart metric'}).getByRole('button',{name:'Earnings',exact:true}).click();
  report.checks.push('Delayed full allocation success retains older reward history; overlapping allocation totals are counted once; aggregated license values are labeled peak recorded daily throughout keyboard tooltip/readout');

  await page.evaluate(()=>window.__overviewOptions({phase:'error'}));
  await chart.getByRole('alert').filter({hasText:/Unique licenses per day could not be read/}).waitFor();
  assert.ok((await chart.innerText()).includes('$200.00'));
  await chart.getByRole('button',{name:'Retry license read'}).click();
  await chart.getByText(/Weekly rewards/).waitFor();
  assert.ok((await chart.innerText()).includes('$231.00'));
  await page.evaluate(()=>window.__overviewOptions({days:0,phase:'none'}));
  await chart.getByText('No earnings recorded in this period.').waitFor();
  assert.equal(await periods.getByRole('button').count(),4);
  await page.evaluate(()=>window.__overviewOptions({phase:'unavailable'}));
  await chart.getByText('Earnings history is temporarily unavailable.').waitFor();
  assert.equal(await periods.getByRole('button').count(),4);
  report.checks.push('Loading, failed allocation read/retry, empty history and unavailable rewards retain period controls and do not invent zero rewards');

  await page.evaluate(()=>window.__overviewOptions({days:5000,phase:'none'}));
  await chart.getByText(/Monthly rewards/).waitFor();
  assert.ok((await chart.innerText()).includes('$5,000.00'));
  assert.ok(await chart.locator('[data-chart-day]').count()<170);
  report.checks.push('5,000 returned UTC days retain exact total with bounded monthly chart DOM');
  for(const width of [375,768,1280,1440]){
    await page.setViewportSize({width,height:1100});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`overflow ${width}`);
    for(const label of ['7D','30D','90D','All time']){
      const box=await periods.getByRole('button',{name:label,exact:true}).boundingBox();
      assert.ok(box&&box.width>0&&box.x>=0&&box.x+box.width<=width,label+' fits '+width);
    }
    await page.screenshot({path:`${out}/overview-all-${width}.png`,fullPage:true});
    await choose('7D','7D');
    await page.screenshot({path:`${out}/overview-7d-${width}.png`,fullPage:true});
    await choose('All time','All');
    report.layouts.push(width);
  }
  assert.deepEqual(report.browserErrors,[]);
  assert.equal(h.state.calls.length,0);
  console.log(`PASS ${report.checks.length} Overview workflows; ${report.layouts.length} responsive widths; zero paid provider calls`);
} finally {
  await writeFile(`${out}/report.json`,JSON.stringify(report,null,2));
  await browser?.close();await vite?.close();
  await new Promise(resolve=>bff.close(resolve));h.db.close();
}
