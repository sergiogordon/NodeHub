import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { syntheticPNG } from "./fixtures/knowledge-harness.mjs";
import { syntheticPDF } from "./fixtures/knowledge-files.mjs";
import { ACCOUNT_DISCLOSURE } from "../src/lib/account-disclosure.mjs";
import { GOOGLE_OCR_TERMS } from "./support-providers/google-vision.mjs";
test(
  "Google JWT, inline PDF/image requests and global hard caps run through real workerd/D1",
  { timeout: 60000 },
  async (t) => {
    const key = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const privateKey = Buffer.from(
      await crypto.subtle.exportKey("pkcs8", key.privateKey),
    ).toString("base64");
    const config = await readFile(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8",
    );
    const bindings = {
      SUPPORT_KNOWLEDGE_OCR_PROVIDER: GOOGLE_OCR_TERMS.provider,
      SUPPORT_GOOGLE_VISION_APPROVED: "1",
      GOOGLE_VISION_PROJECT_ID: "synthetic-ocr-project",
      GOOGLE_VISION_GLOBAL_MAX_UNITS: "3",
      GOOGLE_VISION_GLOBAL_MAX_MICROS: "4500",
      GOOGLE_VISION_TENANT_APPROVALS: JSON.stringify({
        "worker-google": {
          termsVersion: GOOGLE_OCR_TERMS.version,
          maxUnits: 3,
          maxMicros: 4500,
        },
      }),
      GOOGLE_VISION_SERVICE_ACCOUNT_JSON: JSON.stringify({
        type: "service_account",
        project_id: "synthetic-ocr-project",
        private_key_id: "synthetic-only",
        client_email: "ocr@synthetic-ocr-project.iam.gserviceaccount.com",
        private_key: `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----\n`,
      }),
    };
    const source = `import{createGoogleVision}from'./server/support-providers/google-vision.mjs';export default{async fetch(req,env){try{const b=await req.json(),s={tenantId:'worker-google',subjectId:'owner'},g=createGoogleVision({env,sessionProof:()=>({id:"s".repeat(43)})}),p=await g.profile(s);return Response.json(await g.extract({...b,session:s,consent:{consent:true,ocrProvider:p.provider,ocrTermsVersion:p.termsVersion,ocrConfigurationId:p.configurationId},assertSession:async()=>({revision:'live-revision'})}))}catch(e){return Response.json({code:e.code},{status:e.status??503})}}};`;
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
        name: "google-ocr-test",
        script: bundle.outputFiles[0].text,
        modules: true,
        d1Databases: ["DB"],
        bindings,
        compatibilityDate: config.match(
          /"compatibility_date"\s*:\s*"([0-9-]+)"/,
        )[1],
        compatibilityFlags: JSON.parse(
          config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1],
        ),
        outboundService: async (req) => {
          const u = new URL(req.url);
          if (u.origin === "https://oauth2.googleapis.com") {
            const jwt = new URLSearchParams(await req.text())
              .get("assertion")
              .split(".");
            assert.equal(
              await crypto.subtle.verify(
                "RSASSA-PKCS1-v1_5",
                key.publicKey,
                Buffer.from(jwt[2], "base64url"),
                new TextEncoder().encode(jwt[0] + "." + jwt[1]),
              ),
              true,
            );
            return Response.json({
              access_token: "synthetic-only",
              token_type: "Bearer",
              expires_in: 300,
            });
          }
          assert.equal(u.origin, "https://vision.googleapis.com");
          calls++;
          const b = await req.json(),
            r = b.requests[0];
          assert.deepEqual(r.features, [{ type: "DOCUMENT_TEXT_DETECTION" }]);
          assert.equal(
            req.headers.get("x-goog-user-project"),
            "synthetic-ocr-project",
          );
          const responses = (r.pages ?? [1]).map((pageNumber) => ({
            context: { pageNumber },
            fullTextAnnotation: { text: "Synthetic OCR source evidence." },
          }));
          assert.equal(r.inputConfig?.gcsSource, undefined);
          assert.equal(r.image?.source, undefined);
          return Response.json({
            responses: u.pathname.includes("files")
              ? [{ responses }]
              : responses,
          });
        },
      }),
    );
    t.after(() => mf.dispose());
    const db = await mf.getD1Database("DB");
    await db.prepare("CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT, unetwork_subject TEXT, wallet_address TEXT)").run();
    await db.prepare("INSERT INTO accounts(id,status,unetwork_subject,wallet_address) VALUES('worker-google','active','owner','synthetic-wallet')").run();
    for (const name of [
      "0020_luna_knowledge.sql",
      "0022_google_vision_reservations.sql",
      "0025_account_acceptance.sql",
    ]) {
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
    await db.prepare("CREATE TABLE sessions(id TEXT PRIMARY KEY, account_id TEXT, unetwork_subject TEXT, wallet_address TEXT, expires_at INTEGER, access_expires_at INTEGER)").run();
    await db.prepare("INSERT INTO sessions VALUES(?, 'worker-google','owner','synthetic-wallet',?,?)").bind("s".repeat(43),Date.now()+600000,Date.now()+600000).run();
    await db.prepare("INSERT INTO account_acceptance VALUES('worker-google','owner','accepted-revision',NULL,'synthetic-mutation',?,?,?,'accepted',?,?)").bind(ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,new Date().toISOString(),new Date().toISOString()).run();
    await db
      .prepare(
        "INSERT INTO luna_knowledge(tenant_id,revision,payload,updated_at) VALUES('worker-google','live-revision','[]','2026-10-05')",
      )
      .run();
    const call = async (b) => {
      const r = await mf.dispatchFetch("http://localhost/", {
        method: "POST",
        body: JSON.stringify(b),
      });
      return { status: r.status, value: await r.json() };
    };
    const pdf = await call({
      attemptId: "pdf-attempt-1",
      mime: "application/pdf",
      pageCount: 2,
      image: syntheticPDF([{ image: true }, { image: true }]),
    });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.value.pages.length, 2);
    assert.equal(pdf.value.usage.units, 2);
    const image = await call({
      attemptId: "image-attempt-1",
      mime: "image/png",
      image: syntheticPNG,
    });
    assert.equal(image.status, 200);
    const blocked = await call({
      attemptId: "image-attempt-2",
      mime: "image/png",
      image: syntheticPNG,
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.value.code, "OCR_BUDGET_EXHAUSTED");
    assert.equal(calls, 2);
    assert.equal(
      (
        await db
          .prepare("SELECT sum(units) AS n FROM luna_ocr_reservations")
          .first()
      ).n,
      3,
    );
  },
);
