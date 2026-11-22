import type { DashboardPage } from "../../src/lib/dashboard-pages";

export type Suggestion = { label: string; prompt: string; kind: "ask" | "do"; note?: string; needs?: "leaseReview" | "leaseRevoke" };
export type Capabilities = { writes: boolean; leaseReview: boolean; leaseRevoke: boolean };
const ask = (label: string, prompt = label): Suggestion => ({ label, prompt, kind: "ask" });
const act = (label: string, prompt = label): Suggestion => ({ label, prompt, kind: "do" });

const EARNINGS = ask("How are my earnings this week?", "How are my earnings this week compared with the days before?");
const UNREAD = ask("Any unread messages?", "Do I have unread messages? Summarize who wrote and what they need.");
const WORST = ask("Which licenses are underperforming?", "Which of my leased licenses earned the least over the last 7 days, and why might that be?");
const EXPIRING = ask("Which licenses need attention?", "Which of my licenses are flagged or look like they need attention?");
const REPLY = act("Reply to my newest message", "Read my newest unread conversation and prepare a reply for me to approve.");
const QUEUE = act("Review queued drafts", "Show me the reply drafts waiting for my decision, one at a time, with your recommendation.");

const INACTIVE: Suggestion = { ...ask("Find inactive licenses", "Find my leased licenses with no uptime and no rewards in the last 90 days."), needs: "leaseReview" };
const END_LEASES: Suggestion = { ...act("End leases that have gone silent", "Prepare a list of my leases that have gone silent, with no uptime and no rewards in the last 90 days, for me to approve."), note: "Asks before ending leases", needs: "leaseRevoke" };

const DEFAULTS: Suggestion[] = [EARNINGS, UNREAD, WORST, REPLY];
const BY_PAGE: Partial<Record<DashboardPage, Suggestion[]>> = {
  Overview: [EARNINGS, EXPIRING, UNREAD, REPLY],
  Nodes: [WORST, ask("How many licenses are earning?", "How many of my licenses earned in the last 24 hours, 7 days and 30 days?"), EXPIRING, REPLY],
  Licenses: [INACTIVE, END_LEASES, EXPIRING, WORST, ask("How many are leased right now?", "How many of my licenses are leased, bound and available?"), REPLY],
  Insights: [EARNINGS, WORST, ask("What changed in the last 14 days?", "What changed in my earning licenses over the last 14 days?"), UNREAD],
  Trends: [EARNINGS, ask("What changed in the last 14 days?", "What changed in my earning licenses over the last 14 days?"), WORST, UNREAD],
  Rewards: [EARNINGS, ask("What’s pending, and when?", "How much of my rewards is pending, and when does the next part unlock?"), ask("Show my recent withdrawals"), WORST],
  Messages: [UNREAD, REPLY, QUEUE, ask("Who is still waiting on me?", "Which conversations from the last week still need a reply from me?")],
  Tasks: [ask("Which tasks paid the most?", "Which tasks earned the most over the last 7 days?"), ask("What’s pending, and when?", "How much of my rewards is pending, and when does the next part unlock?"), EARNINGS, UNREAD],
  "License Pass": [ask("How are my passes doing?", "What License Pass dispensers do I have, and what state is each in?"), EXPIRING, UNREAD, REPLY],
  Bridge: [ask("Is anything in transit?", "Is anything on my bridge in transit, and what is the status of recent requests?"), EARNINGS, UNREAD],
  Settings: [ask("What are my lease defaults?", "What are my default lease settings?"), ask("Which automations are on?", "Which NodeHub automations are on, and when did they last run?"), UNREAD],
  Account: [ask("Is my account in good standing?", "What is my account, KYC and messaging status?"), EARNINGS, UNREAD],
  Security: [ask("Is my account in good standing?", "What is my account, KYC and messaging status?"), UNREAD],
};

const allowed = (item: Suggestion, { writes, leaseReview, leaseRevoke }: Capabilities) =>
  (item.needs === "leaseReview" ? leaseReview : item.needs === "leaseRevoke" ? leaseRevoke && leaseReview : writes || item.kind === "ask");

export function suggestionsFor(page: DashboardPage, capabilities: Capabilities): Suggestion[] {
  return (BY_PAGE[page] ?? DEFAULTS).filter(item => allowed(item, capabilities)).slice(0, 4);
}

/** What usually comes next, from what the last answer looked at. */
export function followUps(tools: readonly string[], capabilities: Capabilities): Suggestion[] {
  const { writes } = capabilities;
  const used = new Set(tools);
  const next: Suggestion[] = [];
  if (used.has("send_prepared_action")) next.push(UNREAD);
  else if (used.has("read_conversation") && writes) next.push(act("Draft a reply", "Draft a reply to this conversation and prepare it for my approval."));
  else if (used.has("list_messages")) next.push(...(writes ? [act("Reply to the newest", "Read the newest of these and prepare a reply for my approval.")] : []), ask("Who has waited longest?", "Which of these people has waited longest for a reply?"));
  if (used.has("list_reply_queue") && writes) next.push(act("Take the first one", "Prepare the first queued draft for my approval."));
  if (used.has("get_overview") || used.has("get_task_report")) next.push(ask("What drove that?", "What drove that change? Look at the tasks and the licenses."));
  if (used.has("get_fleet_performance") || used.has("search_licenses")) next.push(ask("Show the history of the first", "Show the last 30 days for the first license you listed."));
  if (capabilities.leaseReview && (used.has("survey_inactive_licenses") || used.has("check_inactive_licenses") || used.has("get_inactive_report")) && !used.has("prepare_lease_revoke")) {
    if (capabilities.leaseRevoke) next.push(END_LEASES);
    else next.push(ask("Which ones are held back?", "Of the licenses you left out of the inactive report, which reasons were most common?"));
  }
  return next.filter(item => allowed(item, capabilities)).slice(0, 3);
}
