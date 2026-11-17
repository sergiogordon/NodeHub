import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { syntheticPDF, syntheticJPEG } from "./fixtures/knowledge-files.mjs";
test(
  "JPEG and mixed PDF validate and extract through real workerd with all egress intercepted",
  { timeout: 60000 },
  async (t) => {
    const config = await readFile(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8",
    );
    const source = `import{createKnowledgeService,createMemoryKnowledgeStore}from'./server/luna-knowledge.mjs';import{createKnowledgeExtractor}from'./server/support-providers/knowledge-extraction.mjs';const k=createKnowledgeService({store:createMemoryKnowledgeStore(),assertOwner:()=>{},imageEnabled:true,extract:createKnowledgeExtractor({now:()=>Date.parse('2026-10-15T00:00:00.000Z'),settings:{runtime:async()=>({revision:'test',apiKey:'sk-synthetic-only'})}})});export default{async fetch(request){try{const b=await request.json(),s={tenantId:b.mime,subjectId:'owner'};const d=await k.command(s,{action:'import',revision:null,image:b.image,mime:b.mime,consent:true,idempotencyKey:'workerd-import-one'});await k.process(s,d.jobs[0].id);return Response.json(await k.status(s));}catch(e){return Response.json({code:e.code,message:e.message},{status:400})}}};`;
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
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "knowledge-file-test",
        script: bundle.outputFiles[0].text,
        modules: true,
        compatibilityDate: config.match(
          /"compatibility_date"\s*:\s*"([0-9-]+)"/,
        )[1],
        compatibilityFlags: JSON.parse(
          config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1],
        ),
        outboundService: async (request) => {
          assert.equal(new URL(request.url).origin, "https://api.openai.com");
          const b = await request.json();
          if (request.url.endsWith("input_tokens"))
            return Response.json({ input_tokens: 100 });
          const pdf = b.input[0].content[0].type === "input_file";
          return Response.json({
            status: "completed",
            usage: { input_tokens: 100, output_tokens: 100 },
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify(
                      pdf
                        ? {
                            pages: [
                              {
                                page: 1,
                                text: "Restart the app.",
                                uncertain: false,
                              },
                              {
                                page: 2,
                                text: "Check the connection.",
                                uncertain: true,
                              },
                            ],
                          }
                        : { text: "Check the connection.", uncertain: true },
                    ),
                  },
                ],
              },
            ],
          });
        },
      }),
    );
    t.after(() => mf.dispose());
    for (const [mime, image] of [
      ["image/jpeg", syntheticJPEG],
      ["application/pdf", syntheticPDF()],
    ]) {
      const response = await mf.dispatchFetch("http://local.invalid", {
          method: "POST",
          body: JSON.stringify({ mime, image }),
        }),
        body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.jobs[0].state, "review");
      if (mime === "application/pdf")
        assert.equal(body.draft.sources[0].pages.length, 2);
    }
  },
);
