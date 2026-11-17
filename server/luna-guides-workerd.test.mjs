import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { syntheticPDF } from "./fixtures/knowledge-files.mjs";
test(
  "80-page native and 20-page mixed guides persist separate encrypted D1 records through real workerd, bounded extraction and publication",
  { timeout: 60000 },
  async (t) => {
    const config = await readFile(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8",
    );
    const source = `import{createKnowledgeService}from'./server/luna-knowledge.mjs';import{createGuideService}from'./server/luna-guides.mjs';import{createD1KnowledgeStore}from'./server/storage/d1-luna-knowledge.mjs';import{createD1GuideStore}from'./server/storage/d1-luna-guides.mjs';import{createKnowledgeExtractor}from'./server/support-providers/knowledge-extraction.mjs';export default{async fetch(request,env){try{const b=await request.json(),s={tenantId:'worker-guide',subjectId:'synthetic-owner'},store=createD1GuideStore({db:env.DB,storageKey:'ab'.repeat(32)});let g;const k=createKnowledgeService({store:createD1KnowledgeStore({db:env.DB,storageKey:'ab'.repeat(32)}),assertOwner:()=>{},guideManifest:(s,b)=>g.manifest(s,b),readGuidePolicies:(s,r)=>g.policies(s,r)});g=createGuideService({store,assertOwner:()=>{},knowledgeSnapshot:s=>k.snapshot(s),authorizeVisual:async()=>{},extract:createKnowledgeExtractor({now:()=>Date.parse("2026-10-15T00:00:00.000Z"),settings:{runtime:async()=>({revision:'test',apiKey:'sk-synthetic-only'})}})});let data;if(b.op==='upload')data=await g.upload(s,b);if(b.op==='step')data=await g.step(s,b.id);if(b.op==='review')data=await g.action(s,b);if(b.op==='preview')data=await g.preview(s,b);if(b.op==='publish')data=await k.publishGuide(s,{...b,revision:(await k.status(s)).revision});if(b.op==='snapshot')data=await k.snapshot(s);return Response.json(data)}catch(e){return Response.json({code:e.code},{status:400})}}};`;
    const bundle = await build({
      stdin: {
        contents: source,
        resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      external: ["node:*"],
    });
    let calls = 0;
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "guide-storage-test",
        script: bundle.outputFiles[0].text,
        modules: true,
        d1Databases: ["DB"],
        compatibilityDate: config.match(
          /"compatibility_date"\s*:\s*"([0-9-]+)"/,
        )[1],
        compatibilityFlags: JSON.parse(
          config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1],
        ),
        outboundService: async (request) => {
          assert.equal(new URL(request.url).origin, "https://api.openai.com");
          const b = await request.json();
          assert.equal(b.tools, undefined);
          if (request.url.endsWith("input_tokens"))
            return Response.json({ input_tokens: 100 });
          calls++;
          assert.equal(b.store, false);
          const data = b.input[0].content[0].file_data.split(",")[1];
          const parsed = Buffer.from(data, "base64").toString("latin1");
          assert.equal((parsed.match(/\/Type \/Page\b/g) ?? []).length, 2);
          return Response.json({
            status: "completed",
            usage: { input_tokens: 100, output_tokens: 100 },
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      pages: [
                        {
                          page: 1,
                          text: "Check connection.",
                          uncertain: false,
                        },
                        {
                          page: 2,
                          text: "Check connection and visual evidence.",
                          uncertain: true,
                        },
                      ],
                    }),
                  },
                ],
              },
            ],
          });
        },
      }),
    );
    t.after(() => mf.dispose());
    const db = await mf.getD1Database("DB");
    await db.prepare("CREATE TABLE accounts(id TEXT PRIMARY KEY)").run();
    await db.prepare("INSERT INTO accounts(id) VALUES('worker-guide')").run();
    for (const name of ["0020_luna_knowledge.sql", "0021_luna_guides.sql"]) {
      const sql = await readFile(
        new URL("../migrations/" + name, import.meta.url),
        "utf8",
      );
      for (const stmt of sql
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(stmt).run();
    }
    const call = async (body) => {
      const r = await mf.dispatchFetch("http://local.invalid", {
          method: "POST",
          body: JSON.stringify(body),
        }),
        v = await r.json();
      assert.equal(r.status, 200, JSON.stringify(v));
      return v;
    };
    for (const mixed of [false, true]) {
      const pageCount = mixed ? 20 : 80;
      let j = await call({
        op: "upload",
        name: mixed ? "mixed.pdf" : "native.pdf",
        mime: "application/pdf",
        file: syntheticPDF(
          Array.from({ length: pageCount }, (_, i) => ({
            text: `Connection native clause ${i + 1}.`,
            ...(mixed && i % 2 ? { image: true } : {}),
          })),
        ),
        consent: mixed,
        idempotencyKey: crypto.randomUUID(),
      });
      for (let i = 0; i < pageCount / 2; i++) j = await call({ op: "step", id: j.id });
      assert.equal(j.state, "ready", j.error);
      assert.equal(j.completedPages, pageCount);
      for (let page = 1; page <= pageCount; page++)
        j = await call({
          op: "review",
          action: "review",
          jobId: j.id,
          revision: j.revision,
          page,
          idempotencyKey: crypto.randomUUID(),
        });
      assert.match(
        (await call({ op: "preview", jobId: j.id, sample: "connection" }))
          .reply,
        /Connection/,
      );
      await call({
        op: "publish",
        jobId: j.id,
        jobRevision: j.revision,
        idempotencyKey: crypto.randomUUID(),
        reviewed: true,
        reviewedIssues: [...new Set(j.pageRefs.flatMap((p) => p.issues))],
      });
      const snapshot = await call({ op: "snapshot" });
      assert.equal(snapshot.guideRefs.at(-1).pageCount, pageCount);
      assert.ok(
        snapshot.policies
          .filter((p) => p.fileId)
          .some((p) => p.content.includes(`native clause ${pageCount}.`)),
      );
    }
    assert.equal(calls, 10);
    assert.equal(
      (await db.prepare("SELECT reserved_cents FROM luna_guide_budget").first())
        .reserved_cents,
      100,
    );
    for (const table of [
      "luna_guide_jobs",
      "luna_guide_files",
      "luna_guide_pages",
      "luna_guide_sections",
    ])
      assert.doesNotMatch(
        JSON.stringify(await db.prepare("SELECT payload FROM " + table).all()),
        /Connection native|visual evidence/,
      );
  },
);
