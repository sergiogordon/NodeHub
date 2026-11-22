import { defineTool } from "eve/tools";
import { z } from "zod";
import { checkedAction } from "../lib/approval.ts";
import { callNodeHub, explain, NodeHubError, type SessionLike } from "../lib/nodehub.ts";

const inputSchema = z.object({ actionId: z.string().min(1).max(64), digest: z.string().length(64) });

export default defineTool({
  description: "Show the owner the approval card for a prepared action and, if they approve, carry it out once. Call this right after every prepare step, with exactly the values it returned.",
  inputSchema,
  availableInSubagents: false,
  approval: { request: checkedAction, prompt: () => "Review and approve this in NodeHub." },
  async execute(input, ctx) {
    try { return { ok: true, ...(await callNodeHub<Record<string, unknown>>("tool", ctx.session as unknown as SessionLike, { tool: "execute_action", input }, { signal: ctx.abortSignal })) }; }
    catch (error) {
      const refusal = explain(error);
      // The answer was lost, not necessarily the message.
      if (!(error instanceof NodeHubError) || error.code === "NODEHUB_UNAVAILABLE" || (error.status >= 500 && error.code !== "AGENT_WRITES_DISABLED")) return { ...refusal, help: "NodeHub did not answer, so the message may have been sent. Do not prepare it again. Call send_prepared_action once more with the same values to read what happened." };
      return refusal;
    }
  },
});
