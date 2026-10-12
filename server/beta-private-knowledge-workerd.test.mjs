import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readD1MigrationStatements } from "./storage/migration-fixtures.mjs";

test("private beta owner imports real text/Markdown, reviews and publishes encrypted D1 knowledge without enabling providers", { timeout: 60000 }, async t => {
  const account = privateKeyToAccount(generatePrivateKey());
  const config = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const persisted = await mkdtemp(join(tmpdir(), "nodehub-beta-knowledge-"));
  const source = `
    import { createCloudflareRuntime } from './server/runtime/cloudflare-runtime.mjs';
    import { assertBetaSafety, betaReadOnlyFetch, betaRequestGate } from './server/beta-policy.mjs';
    let runtime;
    export default {async fetch(request,env){
      const settings={...env,NODE_ENV:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',
        NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:'https://beta.unetworknodes.io',
        NODEHUB_BETA_NETWORK_ACCESS:'public',NODEHUB_STORAGE_KEY:'ab'.repeat(32),
        SUPPORT_ASSIST_SELF_SERVICE:'0',SUPPORT_KNOWLEDGE_TEXT_ONLY:'1',
        UNETWORK_LIVE_MUTATIONS:'0',UNETWORK_LIVE_MESSAGING:'0',NODEHUB_REVIEWED_MESSAGING:'0',
        NODEHUB_ACCOUNT_SETTINGS_ENABLED:'0',NODEHUB_PUBLIC_DEMO:'0',NODEHUB_COMMUNITY_BACKGROUND:'0',NODEHUB_COMMUNITY_DELIVERY:'0',NODEHUB_COMMUNITY_EXECUTOR_APPROVED:'0',NODEHUB_LICENSE_PASS_ISSUING:'0',NODEHUB_LICENSE_PASS_WRITES_FROZEN:'1',
        OWNER_BETA_OCR_ENABLED:'0',OWNER_COMMUNITY_GENERATION:'0',OWNER_BETA_CONTEXT_72H_ENABLED:'0',NODEHUB_BETA_SCHEDULER_ENABLED:'0',
        BFF_LOCAL_AUTH:'0',BFF_DEMO_SESSION:'0',
        ASSETS:{fetch:async()=>new Response('<html></html>')},AUTOMATION_QUEUE:{send:()=>{throw new Error('Queue must stay inert')}}};
      const denial=betaRequestGate(request,settings);if(denial)return denial;assertBetaSafety(settings);
      if(!runtime)runtime=createCloudflareRuntime({env:settings,upstreamFetch:betaReadOnlyFetch(async(url)=>{
        const path=new URL(url).pathname;
        if(path==='/auth/v1/token')return Response.json({access_token:'local-test-access',refresh_token:'local-test-refresh',expires_in:3600,token_type:'bearer',user:{id:'knowledge-owner'}});
        if(path==='/auth/v1/user'){const sub='web3:ethereum:'+env.TEST_WALLET.toLowerCase();return Response.json({id:'knowledge-owner',identities:[{id:sub,user_id:'knowledge-owner',provider:'web3',identity_data:{sub}}]});}
        throw new Error('Unexpected provider path '+path);
      })});
      const headers=new Headers(request.headers);headers.set('host',new URL(request.url).host);
      return runtime.fetch(new Request(request,{headers}));
    }};`;
  const bundle = await build({ stdin: { contents: source, resolveDir: fileURLToPath(new URL("../", import.meta.url)) }, bundle: true, write: false, format: "esm", platform: "node", external: ["node:*"] });
  let outbound = 0;
  const options = { name: "beta-private-knowledge", script: bundle.outputFiles[0].text, modules: true,
    compatibilityDate: config.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)[1],
    compatibilityFlags: JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]),
    bindings: { TEST_WALLET: account.address }, d1Databases: { DB: "beta-private-knowledge-local" }, d1Persist: persisted,
    outboundService: () => { outbound++; return Response.json({ error: "EXTERNAL_REQUEST_FORBIDDEN" }, { status: 403 }); } };
  const worker = new Miniflare(convertV4MiniflareOptions(options));
  t.after(async () => { await worker.dispose(); await rm(persisted, { recursive: true, force: true }); });
  let db = await worker.getD1Database("DB");
  // Canonical executor cutover triggers are never installed in isolated beta.
  for (const sql of readD1MigrationStatements({excludePrefixes:['0028_']})) await db.prepare(sql).run();
  let cookie = "";
  const call = async (path, body, anonymous = false) => {
    const response = await worker.dispatchFetch("https://beta.unetworknodes.io" + path, { method: body === undefined ? "GET" : "POST",
      headers: { origin: "https://beta.unetworknodes.io", "sec-fetch-site": "same-origin", "cf-connecting-ip": "203.0.113.7", cookie: anonymous ? "" : cookie,
        ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cookies = response.headers.getSetCookie();
    if (cookies.length && !anonymous) cookie = cookies.map(value => value.split(";")[0]).join("; ");
    const text = await response.text();
    assert.match(response.headers.get("content-type") ?? "", /application\/json/, `${path}: ${text}`);
    return { status: response.status, body: JSON.parse(text) };
  };
  const route = "/api/settings/luna/knowledge";
  assert.equal((await call("/api/session")).body.data.supportKnowledgeAvailable, false);
  assert.equal((await call(route)).status, 401);
  const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
  assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
  const verify = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) });
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  const session = (await call("/api/session")).body.data;
  assert.equal(session.supportKnowledgeAvailable, true);
  assert.equal(session.lunaSettingsAvailable, false);
  assert.equal((await call("/api/settings/luna")).status, 503);
  assert.equal((await call(route)).body.data.active, null);

  const published = [];
  for (const [mime, name, text] of [
    ["text/plain", "connection.txt", "Connection guide: restart the app, then check the network connection. If the issue remains, describe the observed error."],
    ["text/markdown", "privacy.md", "# Privacy guide\nNever share wallet seed phrases or API keys. Describe the issue without sending credentials."],
  ]) {
    const uploaded = await call(route + "/guides", { name, mime, file: Buffer.from(text).toString("base64"), idempotencyKey: crypto.randomUUID() });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
    let job = uploaded.body.data;
    const stepped = await call(route + `/guides/${job.id}/step`, {});
    assert.equal(stepped.status, 200, JSON.stringify(stepped.body)); job = stepped.body.data;
    assert.equal(job.state, "ready");
    const knowledge = (await call(route)).body.data;
    const publishBody = { revision: knowledge.revision, jobRevision: job.revision, idempotencyKey: crypto.randomUUID(), reviewed: true, reviewedIssues: [...new Set(job.pageRefs.flatMap(page => page.issues))] };
    assert.equal((await call(route + `/guides/${job.id}/publish`, publishBody)).status, 409, "unreviewed source pages cannot publish");
    for (let page = 1; page <= job.pageCount; page++) {
      const reviewed = await call(route + `/guides/${job.id}/action`, { action: "review", revision: job.revision, page, idempotencyKey: crypto.randomUUID() });
      assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body)); job = reviewed.body.data;
    }
    const result = await call(route + `/guides/${job.id}/publish`, { ...publishBody, jobRevision: job.revision, idempotencyKey: crypto.randomUUID() });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.active.guideRefs.at(-1).fileId, job.id);
    const page = await call(route + `/guides/${job.id}/pages/1`);
    assert.equal(page.status, 200); assert.ok(page.body.data.guidance.includes(text.slice(-40)));
    published.push({ id: job.id, text });
  }
  const durable = (await call(route)).body.data;
  await worker.setOptions(convertV4MiniflareOptions({ ...options, script: options.script + "\n// Force fresh workerd isolate for durability verification." }));
  db = await worker.getD1Database("DB");
  assert.equal((await call("/api/session")).body.data.supportKnowledgeAvailable, true);
  const fresh = (await call(route)).body.data;
  assert.equal(fresh.active.id, durable.active.id); assert.equal(fresh.active.guideRefs.length, 2);
  for (const item of published) assert.ok((await call(route + `/guides/${item.id}/pages/1`)).body.data.guidance.includes(item.text.slice(-40)));
  for (const table of ["luna_knowledge", "luna_guide_jobs", "luna_guide_files", "luna_guide_pages", "luna_guide_sections"]) {
    assert.doesNotMatch(JSON.stringify(await db.prepare(`SELECT payload FROM ${table}`).all()), /Connection guide|Privacy guide|wallet seed phrases/);
  }
  for (const table of ["support_ai_settings", "support_runs", "luna_ocr_reservations", "messaging_outbox"]) assert.equal((await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n, 0);
  assert.equal(outbound, 0, "all real provider egress is prohibited");
  assert.equal((await call(route, undefined, true)).status, 401);
  assert.equal((await call(route + "/guides", { name: "unauth.txt", mime: "text/plain", file: Buffer.from("Do not import anonymously.").toString("base64"), idempotencyKey: crypto.randomUUID() }, true)).status, 401);
  assert.equal((await call("/api/licenses/messaging/support-brain/runs", { licenseId: "not-read", conversationId: "not-read", idempotencyKey: "not-spent" })).status, 503);
});
