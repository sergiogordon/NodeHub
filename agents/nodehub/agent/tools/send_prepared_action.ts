import { defineTool } from "eve/tools";
import type { ApprovalContext } from "eve/tools/approval";
import { z } from "zod";
import { callNodeHub, explain, NodeHubError, type SessionLike } from "../lib/nodehub.ts";

const inputSchema = z.object({ actionId: z.string().min(1).max(64), digest: z.string().length(64) });
type Input = z.infer<typeof inputSchema>;

/**
 * NodeHub decides whether this call names a stored action that can still be
 * approved. The text and recipient are never in the call: the owner reads them
 * from NodeHub. One already carried out is denied with what became of it. The
 * policy runs again after approval, right before execution.
 */
async function policy({ session, toolInput, abortSignal }: ApprovalContext<Input>) {
  if (!toolInput) return "user-approval" as const;
  try {
    const check = await callNodeHub<{ ok: boolean; reason: string | null; meaning: string | null }>("tool", session as unknown as SessionLike, { tool: "check_action", input: toolInput }, { signal: abortSignal });
    return check.ok ? ("user-approval" as const) : { type: "denied" as const, reason: check.meaning ?? (check.reason === "AGENT_WRITES_DISABLED" ? "Actions are switched off." : check.reason === "AGENT_ACTION_EXPIRED" ? "The approval window ended. Nothing was sent. Prepare it again." : "This does not match what was prepared. Nothing was sent.") };
  } catch (error) { return { type: "denied" as const, reason: explain(error).help }; }
}

export default defineTool({
  description: "Show the owner the approval card for a prepared action and, if they approve, carry it out once. Call this right after every prepare step, with exactly the values it returned.",
  inputSchema,
  availableInSubagents: false,
  approval: { request: policy, prompt: () => "Review and approve this in NodeHub." },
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
