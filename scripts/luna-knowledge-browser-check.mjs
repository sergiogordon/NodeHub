// Controlled local UI/BFF/SQLite acceptance. External inference and sends mocked.
/* global document, innerWidth */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createServer as createViteServer } from "vite";
import {
  knowledgeHarness,
  syntheticPNG,
} from "../server/fixtures/knowledge-harness.mjs";
import {
  syntheticJPEG,
  syntheticPDF,
} from "../server/fixtures/knowledge-files.mjs";
import { configureSyntheticGoogle } from "../server/fixtures/google-ocr.mjs";
const { chromium } = await import(
  pathToFileURL(
    process.env.PW_MODULE ??
      `${process.cwd()}/.browser-tools/node_modules/playwright/index.mjs`,
  ).href
);
const googleOCR = process.env.GOOGLE_OCR_TEST === "1";
const textOnly = process.env.LUNA_TEXT_ONLY_TEST === "1";
assert.equal(textOnly && googleOCR,false,'Text-only acceptance cannot enable an OCR adapter');
const out = textOnly ? "artifacts/luna-text-only" : googleOCR
  ? "artifacts/google-ocr-browser"
  : "artifacts/luna-knowledge";
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const h = await knowledgeHarness({ origin, guideGate: true });
if(textOnly){h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.restart();}
if (googleOCR) await configureSyntheticGoogle(h);
await h.setup();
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
      `<html><head><title>Local Luna knowledge acceptance</title></head><body><div id="root"></div><script type="module">import React from 'react';import{createRoot}from'react-dom/client';import{LunaSettings}from'/src/components/luna-settings.tsx';import'/src/index.css';createRoot(document.getElementById('root')).render(React.createElement('main',{className:'mx-auto max-w-4xl p-4'},React.createElement(LunaSettings)));</script></body></html>`,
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
  cacheDir: `${process.cwd()}/.browser-tools/node_modules/.vite-luna-${googleOCR ? "google" : "openai"}`,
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
  scope: textOnly ? 'local production text-only Luna components, authenticated BFF and SQLite; zero extraction/model calls' : `local real Luna components, authenticated BFF, SQLite, synthetic ${googleOCR ? "Google OAuth/Vision and OpenAI reply" : "OpenAI"} transport; no paid inference`,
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
    channel: process.env.PW_CHANNEL ?? "chrome",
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
  const editor = page.getByLabel("Editable draft", { exact: true });
  const original = "Restart the app and check your connection.";
  await editor.fill(original);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page
    .getByText("Draft saved. Review sources and preview before publishing.")
    .waitFor();
  await page.getByLabel("Sample support question").fill("connection");
  await page.getByRole("button", { name: "Preview sample reply" }).click();
  await page.getByText(/local policy preview/).waitFor();
  await page
    .getByRole("button", { name: "Publish reviewed knowledge" })
    .click();
  await page
    .getByText(
      "Publication updated. New replies will use the current snapshot.",
    )
    .waitFor();
  assert.equal(await editor.inputValue(), original);
  report.checks.push(
    "Text save, source evidence, free preview, explicit publish, published content remains editable",
  );
  await editor.fill(original + " Unsaved edit.");
  await page.getByRole("button", { name: "Refresh knowledge" }).click();
  await page.getByText(/Your unsaved text is preserved/).waitFor();
  assert.equal(await editor.inputValue(), original + " Unsaved edit.");
  await editor.fill(original);
  if(textOnly){
    assert.equal(await page.getByLabel('Private screenshot or PDF',{exact:true}).count(),0);
    assert.equal(await page.getByLabel('Support guide file',{exact:true}).getAttribute('accept'),'.txt,.md');
    const guide=Array.from({length:800},(_,i)=>`Check the connection and restart the app if needed. Reviewed clause ${i+1}.\n`).join('');
    assert.ok(Buffer.byteLength(guide)>31000);
    await page.getByLabel('Support guide file',{exact:true}).setInputFiles({name:'complete-guide.md',mimeType:'text/markdown',buffer:Buffer.from(guide)});
    await page.getByRole('button',{name:'Import guide as draft',exact:true}).click();
    await page.getByRole('status').filter({hasText:/Completed (\d+) of \1 pages/}).waitFor({timeout:45000});
    const refs=await page.getByLabel('Guide source page',{exact:true}).locator('option').count();
    assert.ok(refs>1);
    for(let i=1;i<=refs;i++){
      await page.getByLabel('Guide source page',{exact:true}).selectOption(String(i));
      await page.getByRole('button',{name:`Mark page ${i} reviewed`,exact:true}).click();
      await page.getByLabel('Guide source page',{exact:true}).locator(`option[value="${i}"]`).filter({hasText:'reviewed'}).waitFor({state:'attached'});
    }
    await page.getByRole('button',{name:'Preview guide reply — free',exact:true}).click();
    await page.getByLabel(/I reviewed every page and resolved source/).check();
    const previous=(await h.call('/api/settings/luna/knowledge')).body.data.active.id;
    await page.getByRole('button',{name:'Publish reviewed guide',exact:true}).click();
    await page.waitForFunction(async id=>(await(await fetch('/api/settings/luna/knowledge')).json()).data.active.id!==id,previous);
    const job=(await h.call('/api/settings/luna/knowledge/guides')).body.data.jobs[0];
    let complete='';
    for(let i=1;i<=refs;i++)complete+=(await h.call(`/api/settings/luna/knowledge/guides/${job.id}/pages/${i}`)).body.data.nativeText;
    assert.equal(complete,guide,'Complete guide must survive storage and review without truncation');
    assert.equal(h.state.calls.length,0);
    report.checks.push(`Text-only ${Buffer.byteLength(guide)}-byte Markdown: complete source, ${refs} blocks reviewed, free preview and explicit publication; no OCR/model calls`);
  } else {
  await page
    .getByLabel("Private screenshot or PDF", { exact: true })
    .setInputFiles({
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: Buffer.from(syntheticPNG, "base64"),
    });
  await page
    .getByRole("group", { name: "Import a screenshot or PDF", exact: true })
    .getByLabel(
      googleOCR ? /I authorize this private image/ : /I authorize this file/,
    )
    .check();
  await page.getByRole("button", { name: "Extract private source" }).click();
  await page.getByText("Import: review", { exact: true }).waitFor();
  assert.ok((await editor.inputValue()).includes(original));
  assert.equal(
    await page
      .getByRole("button", { name: "Publish reviewed knowledge" })
      .isEnabled(),
    false,
  );
  await page.getByText(/^Source evidence \(\d+\)$/).waitFor();
  await page.getByRole("button", { name: "View original source" }).click();
  await page
    .getByAltText("Private screenshot or PDF source", { exact: true })
    .waitFor();
  await page
    .getByLabel(/I compared the extraction with the original file/)
    .check();
  await page
    .getByRole("button", { name: "Publish reviewed knowledge" })
    .click();
  await page
    .getByText(
      "Publication updated. New replies will use the current snapshot.",
    )
    .waitFor();
  report.checks.push(
    "Private PNG → async extraction → source review → required transcription acknowledgment → explicit publish",
  );
  await page.getByText("Version history (2)", { exact: true }).click();
  await page
    .getByRole("button", { name: "Restore this version" })
    .nth(1)
    .click();
  await page
    .getByText(
      "Publication updated. New replies will use the current snapshot.",
    )
    .waitFor();
  assert.equal(await editor.inputValue(), original);
  report.checks.push("Audited restore retains original published text");
  for (const [name, mime, base64] of [
    ["synthetic.jpg", "image/jpeg", syntheticJPEG],
    ["synthetic.pdf", "application/pdf", syntheticPDF()],
  ]) {
    const previousLength = (await editor.inputValue()).length;
    await page
      .getByLabel("Private screenshot or PDF", { exact: true })
      .setInputFiles({
        name,
        mimeType: mime,
        buffer: Buffer.from(base64, "base64"),
      });
    await page
      .getByRole("group", { name: "Import a screenshot or PDF", exact: true })
      .getByLabel(
        googleOCR ? /I authorize this private image/ : /I authorize this file/,
      )
      .check();
    await page.getByRole("button", { name: "Extract private source" }).click();
    for (let attempt = 0; attempt < 100; attempt++) {
      const data = await (
        await page.request.get(origin + "/api/settings/luna/knowledge")
      ).json();
      if (data.data.jobs[0].state === "review") break;
      await page.waitForTimeout(100);
    }
    await page.waitForFunction(
      (length) =>
        document.querySelector("#luna-knowledge-text").value.length > length,
      previousLength,
    );
    await page.getByLabel(/I compared the extraction/).check();
    if (mime === "application/pdf") {
      await page.getByText(/all 2 PDF pages included/).waitFor();
      await page
        .getByRole("button", { name: "View original source" })
        .first()
        .click();
      await page
        .getByRole("link", {
          name: "Download private original PDF for page comparison",
        })
        .waitFor();
    }
    await page
      .getByRole("button", { name: "Publish reviewed knowledge" })
      .click();
    await page
      .getByText(
        "Publication updated. New replies will use the current snapshot.",
      )
      .waitFor();
    report.checks.push(
      `${mime}: private import, source review and explicit publication`,
    );
  }
  for (const mixed of [false, true]) {
    await page.getByLabel("Support guide file", { exact: true }).setInputFiles({
      name: mixed ? "mixed20.pdf" : "native20.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(
        syntheticPDF(
          Array.from({ length: 20 }, (_, i) => ({
            text: `Check connection. Essential native clause ${i + 1}.`,
            ...(mixed && i % 2 ? { image: true } : {}),
          })),
        ),
        "base64",
      ),
    });
    if (mixed)
      await page
        .getByRole("region", { name: "Support guides", exact: true })
        .getByLabel(
          googleOCR
            ? /I authorize this private image/
            : /I authorize visual page extraction/,
        )
        .check();
    await page
      .getByRole("button", { name: "Import guide as draft", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: /Completed 20 of 20 pages/ })
      .waitFor({ timeout: 45000 });
    for (let i = 1; i <= 20; i++) {
      await page
        .getByLabel("Guide source page", { exact: true })
        .selectOption(String(i));
      await page
        .getByRole("button", { name: `Mark page ${i} reviewed`, exact: true })
        .waitFor();
      await page.waitForFunction(
        (n) =>
          document
            .querySelector('[aria-label="Guide page guidance"]')
            ?.value.includes(`Essential native clause ${n}.`),
        i,
      );
      await page
        .getByRole("button", { name: `Mark page ${i} reviewed`, exact: true })
        .click();
      await page
        .getByLabel("Guide source page", { exact: true })
        .locator(`option[value="${i}"]`)
        .filter({ hasText: "reviewed" })
        .waitFor({ state: "attached" });
    }
    await page
      .getByRole("button", { name: "Preview guide reply — free", exact: true })
      .click();
    await page.getByLabel(/I reviewed every page and resolved source/).check();
    const before = (await h.call("/api/settings/luna/knowledge")).body.data
      .active.id;
    await page
      .getByRole("button", { name: "Publish reviewed guide", exact: true })
      .click();
    await page.waitForFunction(async (previous) => {
      const r = await fetch("/api/settings/luna/knowledge");
      const v = await r.json();
      return v.data.active.id !== previous;
    }, before);
    report.checks.push(
      `${mixed ? "Mixed" : "Native"} 20-page guide: durable batches, complete native evidence, every page review, free preview and explicit publication`,
    );
  }
  }
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      `overflow at ${width}`,
    );
    await page.screenshot({
      path: `${out}/knowledge-${width}.png`,
      fullPage: true,
    });
    report.layouts.push(width);
  }
  await page.getByRole("button", { name: "Archive tenant knowledge" }).click();
  await page.getByText(/Shared guidance only/).waitFor();
  report.checks.push("Archive returns to shared guidance only");
  assert.deepEqual(report.browserErrors, []);
  await writeFile(
    `${out}/browser-target.json`,
    JSON.stringify({ origin, scope: report.scope }),
  );
  console.log(
    `PASS ${report.checks.length} browser workflows and ${report.layouts.length} responsive widths`,
  );
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  await browser?.close();
  await vite.close();
  await new Promise((resolve) => bff.close(resolve));
  h.db.close();
}
