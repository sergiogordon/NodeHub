import { callNodeHub } from "./nodehub.ts";
import { NodeHubError, type SessionLike } from "./refusal.ts";

export type StepResult = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; status: number; field?: string };

/**
 * One NodeHub call as a durable step. Failures come back as values so the
 * workflow body, not the step runner, decides what is retried.
 */
export async function nodeHubStep(session: SessionLike, tool: string, input: Record<string, unknown>): Promise<StepResult> {
  "use step";
  try { return { ok: true, data: await callNodeHub<Record<string, unknown>>("tool", session, { tool, input }) }; }
  catch (error) { return error instanceof NodeHubError ? { ok: false, code: error.code, status: error.status, ...(error.field ? { field: error.field } : {}) } : { ok: false, code: "NODEHUB_UNAVAILABLE", status: 503 }; }
}

