import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { checkedAction } from "../lib/approval.ts";
import { explain, helpFor, lost, NodeHubError, plainSession } from "../lib/refusal.ts";
import { nodeHubStep } from "../lib/steps.ts";
import { waitFor } from "../lib/wait.ts";

const MAX_STEPS = 3000, MIN_WAIT_MS = 250, RETRIES = 4;
const inputSchema = z.object({ actionId: z.string().min(1).max(64), digest: z.string().length(64) });

/**
 * Shows the owner the list to approve, then ends the approved leases one step at
 * a time. A step is safe to repeat: NodeHub rechecks each license live before
 * ending it and never sends the same end twice.
 */
export default defineWorkflowTool({
  description: "Show the owner the approval card for a prepared lease list and, only if they approve it, end those leases, to the end. It can take minutes. Call it right after prepare_lease_revoke, with exactly the values it returned. If it reports being paused, call it again with the same values only when the owner wants to continue.",
  inputSchema,
  availableInSubagents: false,
  approval: { request: checkedAction, prompt: () => "Review and approve this in NodeHub." },
  async execute(input, ctx) {
    "use workflow";
    const session = plainSession(ctx.session);
    let last: Record<string, unknown> | null = null, failures = 0;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      if (ctx.abortSignal.aborted) return { ok: true as const, ...(last ?? {}), done: false, paused: "new_message", help: "Paused because the owner sent a new message. Say what was ended and what is left, and that nothing more is ended until it is continued. Continue only if the owner asks: call this again with the same values." };
      const result = await nodeHubStep(session, "run_lease_revoke", input);
      if (!result.ok) {
        if (lost(result) && failures < RETRIES) { failures += 1; await waitFor(1000 * failures, ctx.abortSignal); continue; }
        const refusal = explain(new NodeHubError(result.code, result.status, result.field));
        return { ...refusal, ...(lost(result) ? { help: "NodeHub did not answer. Nothing more is being ended right now, and nothing is sent twice. Call this again with the same values to continue or to read where it stands." } : {}), ...(last ? { lastKnown: last } : {}) };
      }
      failures = 0;
      last = result.data;
      if (last.done === true) return { ok: true as const, ...last };
      if (last.pause === "session_unavailable") return { ok: true as const, ...last, done: false, help: helpFor("PROVIDER_SESSION_UNAVAILABLE") };
      await waitFor(Math.max(MIN_WAIT_MS, Number(last.retryAfterMs) || 0), ctx.abortSignal);
    }
    return { ok: true as const, ...(last ?? {}), done: false, paused: "step_limit", help: "Still running. Progress is saved. Call this again with the same values to continue." };
  },
});
