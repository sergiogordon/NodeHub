import { defineTool } from "eve/tools";
import type { ApprovalContext } from "eve/tools/approval";
import { z } from "zod";
import { callNodeHub, explain, type SessionLike } from "../lib/nodehub.ts";

const inputSchema = z.object({ actionId: z.string().min(1).max(64), digest: z.string().length(64), summary: z.string().min(1).max(400) });
type Input = z.infer<typeof inputSchema>;

/**
 * NodeHub decides whether this call describes the stored action. A changed
 * recipient, text or summary is denied before the owner sees a card. The
 * policy runs again after approval, right before execution.
 */
async function policy({ session, toolInput, abortSignal }: ApprovalContext<Input>) {
  if (!toolInput) return "user-approval" as const;
  try {
    const check = await callNodeHub<{ ok: boolean; reason: string | null }>("tool", session as unknown as SessionLike, { tool: "check_action", input: toolInput }, { signal: abortSignal });
    return check.ok ? ("user-approval" as const) : { type: "denied" as const, reason: check.reason === "AGENT_WRITES_DISABLED" ? "Actions are switched off." : "This no longer matches what was prepared, or it expired. Prepare it again." };
  } catch (error) { return { type: "denied" as const, reason: explain(error).help }; }
}

export default defineTool({
  description: "Show the owner the approval card for a prepared action and, if they approve, carry it out once. Call this right after every prepare step, with exactly the values it returned.",
  inputSchema,
  availableInSubagents: false,
  approval: { request: policy, prompt: ({ input }) => input.summary },
  async execute(input, ctx) {
    try { return { ok: true, ...(await callNodeHub<Record<string, unknown>>("tool", ctx.session as unknown as SessionLike, { tool: "execute_action", input }, { signal: ctx.abortSignal })) }; }
    catch (error) { return explain(error); }
  },
});
