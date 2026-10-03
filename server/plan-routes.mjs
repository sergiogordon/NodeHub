// Proposed paid surface for the local admission lane. Status, source evidence,
// nodes, rewards, history, drafts and inbox reads remain reachable after expiry.
export function planCapabilityForRequest(path, method) {
  if (["/api/licenses/messaging/assist/draft", "/api/licenses/messaging/assist/batch", "/api/licenses/messaging/support-brain/draft"].includes(path)) return "message.assist";
  if (["/api/automation/run", "/api/automation/retry", "/api/licenses/messaging/scan", "/api/licenses/messaging/scan/retry"].includes(path)) return "features.paid";
  if (method === "POST" && path === "/api/account/settings") return "features.paid";
  if (method === "POST" && /^\/api\/(licenses|license-pass)\//.test(path) && !["/api/licenses/evaluate", "/api/licenses/groups/list", "/api/licenses/messaging/support-brain/feedback"].includes(path)) return "features.paid";
  return null;
}
