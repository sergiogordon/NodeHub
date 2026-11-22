/** Every tool's approval tier. agent.ts denies a tool that is not listed. */
export const TIERS = {
  read: ["get_overview", "search_licenses", "get_license", "get_license_history", "list_license_groups", "get_pending_rewards", "list_reward_allocations", "get_task_report", "list_withdrawals", "get_earning_licenses", "get_fleet_performance", "get_statistics", "get_bridge", "get_account", "list_messages", "read_conversation", "get_reward_review", "list_license_passes", "get_automation_status", "list_reply_queue", "search_knowledge"],
  // Saves a proposal in NodeHub. Nothing leaves until the owner approves it.
  prepare: ["prepare_reply", "prepare_queue_reply"],
  // The owner approves each one in the signed-in NodeHub browser.
  approve: ["send_prepared_action"],
} as const;

export type Tier = keyof typeof TIERS;
export function tierOf(toolName: string): Tier | null {
  for (const [tier, names] of Object.entries(TIERS)) if ((names as readonly string[]).includes(toolName)) return tier as Tier;
  return null;
}
