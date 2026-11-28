import { communityDispatchGate } from "./community-guards.mjs";
import { transitionDraft } from "./community-store.mjs";

const DECIDABLE = ["pending", "approved", "edited"];
const IN_FLIGHT = ["approved", "edited"];

/**
 * Shared, state-guarded delivery for an approved/edited draft. Used by every
 * Community Manager workflow so the rules live in one place:
 *   - never delivers unless the draft is still pending/approved/edited
 *   - checks kill switches before approving or sending
 *   - the send callback performs the atomic claim (sendCommunityOneToOne)
 *   - every terminal state write is compare-and-set, never an unconditional UPDATE
 *
 * @returns {{ status: string, sent?: object }}
 */
export async function deliverApprovedDraft({
  db,
  tenantId,
  draftId,
  finalBody,
  targetState,
  decisionSource,
  send,
  env = process.env,
}) {
  if (targetState !== "approved" && targetState !== "edited") {
    throw new Error(`INVALID_DELIVERY_STATE:${targetState}`);
  }

  const gate = communityDispatchGate(env);
  if (!gate.ok) {
    await transitionDraft(db, tenantId, draftId, DECIDABLE, {
      state: "failed",
      decisionSource: gate.state,
    });
    return { status: gate.state };
  }

  const approved = await transitionDraft(db, tenantId, draftId, DECIDABLE, {
    state: targetState,
    body: finalBody,
    decisionSource,
  });
  if (!approved) return { status: "not_pending" };

  const sent = await send();

  if (sent.ok) {
    await transitionDraft(db, tenantId, draftId, IN_FLIGHT, {
      state: "sent",
      body: finalBody,
      sentMessageId: sent.messageId ?? null,
      decisionSource,
    });
    return { status: "sent", sent };
  }

  if (sent.state === "already_claimed_or_closed") {
    // Another worker owns this draft; leave its state alone.
    return { status: sent.state, sent };
  }

  await transitionDraft(db, tenantId, draftId, IN_FLIGHT, {
    state: sent.state === "thread_head_changed" ? "superseded" : "failed",
    decisionSource: sent.state === "kill_switch" || sent.state === "live_messaging_disabled" ? sent.state : decisionSource,
  });
  return { status: sent.state, sent };
}
