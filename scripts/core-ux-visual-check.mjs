/** Local synthetic fixture screenshots. No external requests or sends. */
/* global document, window */
import {mkdir, writeFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const base=process.env.NODEHUB_TEST_URL??'http://127.0.0.1:5199';
if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw Error('Loopback fixture only');
const out=process.env.OUT_DIR??'artifacts/core-ux/after';await mkdir(out,{recursive:true});
const report={base,fixtureOnly:true,screens:[],errors:[],externalBlocked:[]};
const browser=await chromium.launch({...(process.env.PLAYWRIGHT_EXECUTABLE ? {executablePath:process.env.PLAYWRIGHT_EXECUTABLE} : {channel:'chrome'}),args:['--no-sandbox'],headless:true});
try{for(const width of [375,768,1280,1440])for(const theme of ['light','dark']){
 const context=await browser.newContext({viewport:{width,height:1000},reducedMotion:'reduce',hasTouch:width===375});const page=await context.newPage();
 page.on('pageerror',e=>report.errors.push(String(e)));
 await page.route('**/*',r=>{if(new URL(r.request().url()).origin===base)return r.continue();report.externalBlocked.push(r.request().url());return r.abort();});
 for(const route of ['messages','licenses','insights']){
 await page.goto(`${base}/#/${route}`);await page.waitForTimeout(1000);
 const consent=page.getByRole('button',{name:/continue with essential cookies/i});if(await consent.isVisible())await consent.click();
 const toggle=page.getByRole('button',{name:`Switch to ${theme} theme`,exact:true});if(await toggle.isVisible())await toggle.click();
 await page.getByRole('heading',{name:route[0].toUpperCase()+route.slice(1),exact:true}).first().waitFor();
 await page.waitForLoadState('networkidle');
 await page.waitForTimeout(400);
 const dimensions=await page.evaluate(()=>({width:window.innerWidth,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight}));
 const screenshot=`${out}/${route}-${width}-${theme}.png`;await page.screenshot({path:screenshot,fullPage:true,animations:'disabled'});
 report.screens.push({route,width,theme,...dimensions,screenshot,visibleBusy:await page.locator('[aria-busy="true"]:visible').count(),body:(await page.locator('main').innerText()).slice(0,1800)});
 }
 await context.close();
}}finally{await browser.close();await writeFile(`${out}/report.json`,JSON.stringify(report,null,2));}
console.log(JSON.stringify({screens:report.screens.length,errors:report.errors,overflow:report.screens.filter(x=>x.scrollWidth>x.width)},null,2));
if(report.errors.length||report.screens.some(x=>x.scrollWidth>x.width))process.exitCode=1;
