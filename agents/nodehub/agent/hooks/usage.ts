import { defineHook } from "eve/hooks";
import { callNodeHub, type SessionLike } from "../lib/nodehub.ts";

/** Reports what each model answer cost, so NodeHub can hold the owner to their monthly limit. */
export default defineHook({
  events: {
    async "usage.recorded"(event, ctx) {
      const costUsd = (event.data as { costUsd?: unknown; usage?: { costUsd?: unknown } }).usage?.costUsd ?? (event.data as { costUsd?: unknown }).costUsd;
      if (typeof costUsd !== "number" || !(costUsd > 0)) return;
      try { await callNodeHub("usage", ctx.session as unknown as SessionLike, { turnId: `usage-${ctx.position.line}-${ctx.position.index}`, costUsd: Math.min(costUsd, 100) }); }
      catch (error) { console.error(JSON.stringify({ event: "agent_usage_report_failed", code: error instanceof Error ? error.message.slice(0, 64) : "unknown" })); }
    },
  },
});
