import { defineTool } from "eve/tools";
import { always, never, type ApprovalContext } from "eve/tools/approval";
import { z } from "zod";
import { callNodeHub, explain, type SessionLike } from "./nodehub.ts";

/** A read: no approval, no side effect. */
export function readTool<S extends z.ZodObject>(name: string, description: string, inputSchema: S) {
  return defineTool({
    description, inputSchema, approval: never(), availableInSubagents: false,
    async execute(input, ctx) {
      try { return { ok: true, ...(await callNodeHub<Record<string, unknown>>("tool", ctx.session as unknown as SessionLike, { tool: name, input }, { signal: ctx.abortSignal })) }; }
      catch (error) { return explain(error); }
    },
  });
}

export const licenseId = z.string().min(1).max(128).describe("License id exactly as returned by another tool.");
export type { ApprovalContext };
export { always };
