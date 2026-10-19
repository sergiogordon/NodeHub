import test from "node:test";
import assert from "node:assert/strict";
import { createKnowledgeExtractor } from "./knowledge-extraction.mjs";
import { createMeteredAiRun } from "../ai-run-meter.mjs";

test("visual extraction revalidates the BYOK settings revision after async AI dispatch", async () => {
  let revision = "revision-before";
  let providerCalls = 0;
  let uncertainMarks = 0;
  const ledger = {
    async reserve() {
      revision = "revision-after";
      return { reservationId: "synthetic-reservation" };
    },
    async dispatch() { return { phase: "dispatched" }; },
    async settle() { return { phase: "settled" }; },
    async markUncertain() { uncertainMarks += 1; return { phase: "uncertain" }; },
  };
  const extractor = createKnowledgeExtractor({
    settings: {
      async runtime(_session, expectedRevision) {
        if (expectedRevision && expectedRevision !== revision) {
          throw Object.assign(new Error("MODEL_SETTINGS_CHANGED"), { code: "MODEL_SETTINGS_CHANGED" });
        }
        return { revision, apiKey: "sk-synthetic-test-only" };
      },
    },
    now: () => Date.parse("2026-10-20T00:00:00.000Z"),
    createAiMeter: ({ beforeFetch, idempotencyKey, purpose, provider, fundingMode }) => createMeteredAiRun({
      ledger,
      tenantId: "acct_0123456789abcdef0123456789abcdef",
      maxRuns: 10,
      idempotencyKey,
      purpose,
      provider,
      fundingMode,
      beforeFetch,
      fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
    }),
  });

  await assert.rejects(extractor({
    session: { tenantId: "acct_0123456789abcdef0123456789abcdef" },
    image: "c3ludGhldGljLWltYWdl",
    mime: "image/png",
    pageCount: 1,
    attemptId: "visual-extraction-revocation-window",
  }), { code: "MODEL_SETTINGS_CHANGED" });
  assert.equal(providerCalls, 0);
  assert.equal(uncertainMarks, 1, "the dispatched quota receipt remains conservatively counted");
});
