import { defineWorkflowTool } from "eve/tools";
import { never } from "eve/tools/approval";
import { z } from "zod";
import { explain, helpFor, lost, NodeHubError, plainSession } from "../lib/refusal.ts";
import { nodeHubStep } from "../lib/steps.ts";
import { waitFor } from "../lib/wait.ts";

const MAX_STEPS = 400, MIN_WAIT_MS = 250, RETRIES = 3;
const groups = z.array(z.string().min(1).max(120)).max(20);
const inputSchema = z.object({
  reviewId: z.string().min(1).max(64).describe("Review id exactly as returned by the survey."),
  definition: z.enum(["all_three", "uptime_and_rewards", "rewards_only", "uptime_only", "either"]).describe("What inactive means."),
  unclaimed: z.enum(["include", "exclude", "only"]).optional().describe("Whether licenses nobody has claimed count. Default include."),
  onlyGroups: groups.optional().describe("Only licenses in these groups, by the names the survey listed."),
  excludeGroups: groups.optional().describe("Leave out licenses in these groups, by the names the survey listed."),
});

export default defineWorkflowTool({
  description: "Check each candidate license's own history and settle which are inactive, to the end, then return the progress and totals. Reads only; it can take minutes. Use the review and the definition the owner chose; a different rule needs a new survey.",
  inputSchema,
  approval: never(),
  availableInSubagents: false,
  async execute(input, ctx) {
    "use workflow";
    const session = plainSession(ctx.session);
    let last: Record<string, unknown> | null = null, failures = 0;
    const paused = (pause: string, help: string) => ({ ok: true as const, ...(last ?? { state: "checking" }), paused: pause, help });
    for (let step = 0; step < MAX_STEPS; step += 1) {
      if (ctx.abortSignal.aborted) return paused("new_message", "Checking stopped because the owner sent a new message. Progress is saved. Call this again with the same values to continue.");
      const result = await nodeHubStep(session, "check_inactive_licenses", input);
      if (!result.ok) {
        if (lost(result) && failures < RETRIES) { failures += 1; await waitFor(1000 * failures, ctx.abortSignal); continue; }
        return { ...explain(new NodeHubError(result.code, result.status, result.field)), ...(last ? { lastKnown: last } : {}) };
      }
      failures = 0;
      last = result.data;
      if (last.state !== "checking") return { ok: true as const, ...last };
      if (last.pause === "session_unavailable") return { ok: true as const, ...last, help: helpFor("PROVIDER_SESSION_UNAVAILABLE") };
      await waitFor(Math.max(MIN_WAIT_MS, Number(last.retryAfterMs) || 0), ctx.abortSignal);
    }
    return paused("step_limit", "Checking is still going. Progress is saved. Call this again with the same values to continue.");
  },
});
