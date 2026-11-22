import type { ApprovalContext } from "eve/tools/approval";
import { callNodeHub, explain, helpFor, type SessionLike } from "./nodehub.ts";

type ActionInput = { actionId: string; digest: string };

/**
 * The approval policy of every acting tool. NodeHub decides whether the call
 * names a stored action that can still be approved. The text, recipient or list
 * are never in the call: the owner reads them from NodeHub. One already carried
 * out is denied with what became of it. The policy runs again after approval,
 * right before execution. It only ever asks the owner or denies.
 */
export async function checkedAction({ session, toolInput, abortSignal }: ApprovalContext<ActionInput>) {
  if (!toolInput) return "user-approval" as const;
  try {
    const check = await callNodeHub<{ ok: boolean; reason: string | null; meaning: string | null }>("tool", session as unknown as SessionLike, { tool: "check_action", input: toolInput }, { signal: abortSignal });
    if (check.ok) return "user-approval" as const;
    const fallback = check.reason === "AGENT_WRITES_DISABLED" ? "Actions are switched off."
      : check.reason === "AGENT_LEASE_REVOKE_DISABLED" ? "Ending leases is switched off."
      : check.reason === "AGENT_ACTION_EXPIRED" ? "The approval window ended. Nothing was done. Prepare it again."
      : "This does not match what was prepared. Nothing was done.";
    return { type: "denied" as const, reason: check.meaning ?? fallback };
  } catch (error) { return { type: "denied" as const, reason: explain(error).help }; }
}
