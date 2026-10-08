import test from "node:test";
import assert from "node:assert/strict";
import {
  knowledgeHarness,
  syntheticPNG,
} from "./fixtures/knowledge-harness.mjs";
import { createD1KnowledgeStore } from "./storage/d1-luna-knowledge.mjs";
const route = "/api/settings/luna/knowledge",
  runs = "/api/licenses/messaging/support-brain/runs";
const state = async (h) => (await h.call(route)).body.data;
const save = async (h, text) => {
  const current = await state(h);
  const r = await h.call(route, {
    action: "save",
    revision: current.revision,
    text,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};
const publish = async (h, d, key) => {
  const r = await h.call(route, {
    action: "publish",
    revision: d.revision,
    draftId: d.draft.id,
    idempotencyKey: key,
    reviewed: true,
    reviewedIssues: d.draft.issues,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};
const generate = async (h, key) => {
  const read = await h.call(
    "/api/licenses/messaging?licenseId=knowledge-license&page=1",
  );
  assert.equal(read.status, 200, JSON.stringify(read.body));
  return h.call(runs, {
    licenseId: "knowledge-license",
    conversationId: read.body.data.conversationRef,
    idempotencyKey: key,
  });
};

test("saved private knowledge can preview and deliberately publish with Luna generation disabled", async t => {
  const h = await knowledgeHarness({ imageGate: false });
  t.after(() => h.db.close());
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY = "1";
  h.restart();
  const text = "uGrid production-test data is priced at 2 USD per GB consumed and reported monthly. The net split is unclear. The exact payment day is unconfirmed.";
  const d = await save(h, text);
  assert.equal((await h.call("/api/settings/luna")).body.data.enabled, false);
  const preview = await h.call(route + "/preview", { revision: d.revision, question: "When will uGrid pay out?" });
  assert.equal(preview.status, 200);
  assert.match(preview.body.data.reply, /payment day is unconfirmed/);
  assert.equal((await state(h)).active, null);
  const live = await publish(h, d, "disabled-generation-publish");
  assert.equal(live.active.text, text);
  assert.equal((await h.call("/api/settings/luna")).body.data.enabled, false);
  assert.deepEqual(h.state.calls, []);
  assert.equal((await h.call(route + "/preview", { revision: d.revision, question: "uGrid payout" })).status, 409);
  assert.equal((await h.call(route + "/preview", { revision: live.revision, question: "uGrid payout" }, { cookie: "" })).status, 401);
  h.restart();
  assert.equal((await state(h)).active.id, live.active.id);
});

test("authenticated text and screenshot flows survive isolate restart, feed reply snapshot/source provenance and roll back", async (t) => {
  const h = await knowledgeHarness();
  t.after(() => h.db.close());
  await h.setup();
  let d = await save(h, "Check your connection and restart the app.");
  const preview = await h.call(route + "/preview", {
    revision: d.revision,
    question: "connection",
  });
  assert.match(preview.body.data.reply, /connection/);
  const first = await publish(h, d, "text-publish-one");
  h.restart();
  assert.equal((await state(h)).active.id, first.active.id);
  const textRun = await generate(h, "text-reply-one");
  assert.equal(
    textRun.body.data.availability,
    "generated",
    JSON.stringify(textRun.body),
  );
  assert.equal(
    textRun.body.data.provenance.knowledgeSnapshot.tenantRevisionId,
    first.active.id,
  );
  d = await state(h);
  const imported = await h.call(route, {
    action: "import",
    revision: d.revision,
    image: syntheticPNG,
    mime: "image/png",
    consent: true,
    idempotencyKey: "screenshot-import-one",
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  for (let n = 0; n < 100; n++) {
    d = await state(h);
    if (d.jobs[0].state === "review") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(d.jobs[0].state, "review");
  assert.ok(
    d.draft.text.includes("Check your connection and restart the app."),
  );
  assert.equal(d.active.id, first.active.id);
  assert.equal(
    (
      await h.call(route, {
        action: "publish",
        revision: d.revision,
        draftId: d.draft.id,
        idempotencyKey: "unsafe-publish-one",
        reviewed: true,
      })
    ).status,
    409,
  );
  const second = await publish(h, d, "image-publish-one");
  const imageRun = await generate(h, "image-reply-one");
  assert.equal(
    imageRun.body.data.availability,
    "generated",
    JSON.stringify(imageRun.body),
  );
  assert.equal(
    imageRun.body.data.provenance.knowledgeSnapshot.tenantRevisionId,
    second.active.id,
  );
  assert.ok(
    imageRun.body.data.provenance.policySources.some(
      (p) => p.sourceId === second.active.policies[0].sourceId,
    ),
  );
  const rollback = await h.call(route, {
    action: "rollback",
    revision: second.revision,
    targetId: first.active.id,
    idempotencyKey: "rollback-reply-one",
  });
  assert.equal(rollback.status, 200);
  const rolledRun = await generate(h, "rolled-reply-one");
  assert.equal(
    rolledRun.body.data.provenance.knowledgeSnapshot.tenantRevisionId,
    rollback.body.data.active.id,
  );
  const payload = (
    await h.db
      .prepare("SELECT payload FROM luna_knowledge WHERE tenant_id = ?")
      .bind(h.tenantId)
      .first()
  ).payload;
  assert.doesNotMatch(payload, /Restart|iVBOR|Check your|syntheticKnowledge/);
  const imageRequest = h.state.calls.find(
    (c) => Array.isArray(c.body.input) && c.path.endsWith("/responses"),
  );
  assert.equal(imageRequest.body.input[0].content[0].type, "input_image");
  assert.equal(imageRequest.body.store, false);
});

test("membership/origin/image isolation, new UNO defaults, stale generation and physical retention", async (t) => {
  const a = await knowledgeHarness();
  t.after(() => a.db.close());
  await a.setup();
  const b = await knowledgeHarness({ db: a.db, subject: "second-owner" });
  assert.doesNotMatch(
    JSON.stringify(await state(b)),
    /CCV|Crown|Serg|\$5|45\/55|crowncapital/i,
  );
  assert.equal((await a.call(route, undefined, { cookie: "" })).status, 401);
  assert.equal(
    (
      await a.call(
        route,
        { action: "save", revision: null, text: "X" },
        { requestOrigin: "https://foreign.test" },
      )
    ).status,
    403,
  );
  let d = await save(a, "Restart the app.");
  const live = await publish(a, d, "stale-publish-one");
  a.state.onGeneration = async () => {
    a.state.onGeneration = null;
    const s = await state(a);
    assert.equal(
      (
        await a.call(route, {
          action: "archive",
          revision: s.revision,
          idempotencyKey: "mid-generation-archive",
        })
      ).status,
      200,
    );
  };
  const stale = await generate(a, "stale-generation-one");
  assert.equal(stale.body.data.availability, "unavailable");
  assert.equal(stale.body.data.customerDraft, null);
  d = await save(a, "Restart the app.");
  const imported = await a.call(route, {
    action: "import",
    revision: d.revision,
    image: syntheticPNG,
    mime: "image/png",
    consent: true,
    idempotencyKey: "isolated-image-one",
  });
  assert.equal(imported.status, 200);
  assert.equal(
    (await b.call(route + "/images/" + imported.body.data.jobs[0].id)).status,
    404,
  );
  await a.call(route + "/process", { jobId: imported.body.data.jobs[0].id });
  const store = createD1KnowledgeStore({
    db: a.db,
    storageKey: "ab".repeat(32),
  });
  await store.purgeExpired(Date.now() + 8 * 86400000);
  assert.equal((await store.load(a.tenantId)).jobs[0].image, null);
  assert.ok(live.history[0].actor);
});
