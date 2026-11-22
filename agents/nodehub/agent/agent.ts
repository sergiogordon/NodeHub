import { defineAgent, defineDynamic } from "eve";
import { callNodeHub, type SessionLike } from "./lib/nodehub.ts";
import { tierOf } from "./lib/tiers.ts";

const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";
const FALLBACK: Record<string, string> = {
  "anthropic/claude-sonnet-5.5": "openai/gpt-6.1-sol",
  "anthropic/claude-haiku-5.5": "openai/gpt-6.1-sol",
  "anthropic/claude-opus-5.5": "openai/gpt-6.1-sol",
  "openai/gpt-6.1-sol": "anthropic/claude-sonnet-5.5",
};

// Local runs on synthetic data may use any model. A deployment never reads this.
const devModel = () => (process.env.EVE_DEV === "1" && !process.env.VERCEL ? process.env.NODEHUB_AGENT_DEV_MODEL : undefined);

async function chosenModel(session: SessionLike): Promise<string> {
  try {
    const { model } = await callNodeHub<{ model: string }>("runtime", session, {});
    return Object.hasOwn(FALLBACK, model) ? model : DEFAULT_MODEL;
  } catch { return DEFAULT_MODEL; }
}

export default defineAgent({
  model: defineDynamic(async (ctx) => {
    const model = await ctx.memo(["model", ctx.turn?.id ?? null], () => chosenModel(ctx.session as unknown as SessionLike));
    const local = devModel();
    if (local) return { model: local };
    return {
      model,
      reasoning: "low",
      modelOptions: { providerOptions: { gateway: { zeroDataRetention: true, models: [FALLBACK[model] ?? DEFAULT_MODEL], tags: ["nodehub-agent"] } } },
    };
  }),
  // No shell, files, web or search. The tools in agent/tools are everything it can do.
  defaultTools: false,
  // A tool nobody classified is refused, so a new one starts closed.
  approval: ({ toolName }) => (tierOf(toolName) === null ? { type: "denied", reason: "This tool has no declared approval tier." } : undefined),
  limits: {
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 1.5 || window.inputTokens - window.cacheReadTokens >= 1_500_000,
    sessionTimeoutMs: 14 * 24 * 60 * 60 * 1000,
  },
});
