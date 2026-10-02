// Local demo only. The live support run always uses the Responses provider.
export function createSyntheticSupportProvider() {
  return Object.freeze({
    provider: "synthetic-support",
    modelVersion: "synthetic-2026-09-29",
    async generate(packet) {
      const issue = packet.unansweredMessageIds?.length
        ? packet.transcript.filter(message => packet.unansweredMessageIds.includes(message.id) && message.role === "ulo").map(message => message.body).join(" ")
        : packet.latestMessage?.body ?? "";
      const lower = issue.toLowerCase();
      const license = packet.verifiedLicenseId;
      const policyIds = new Set(packet.policies.map(policy => policy.policyId));
      let draft;
      if (/^(?:hi|hello|hey)[!?.\s]*$/i.test(issue.trim())) {
        draft = "Hi!";
      } else if (/\b(?:withdraw(?:al|als|ing)?|payout|cash out|payment failed)\b/i.test(issue)) {
        draft = `I'm sorry you're having trouble with the withdrawal. Unetwork needs to check the account transaction. Please email support@unetwork.io from your registered Unetwork address and refer to verified license ID ${license}. You can include any relevant transaction details that support has not already received. Regards, Serg`;
      } else if (/\b(?:rewards?|earnings|low pay|low up)\b/i.test(issue)) {
        draft = `I understand why the low rewards are frustrating. Unetwork rewards vary with available tasks, uptime, location, carrier, and review, so I cannot promise an amount or treat the node owner's earnings as your share. Please keep the app active and check for available tasks. CCV also has a $5 early adopter match after at least 5 UP and approved proof, but I cannot confirm your eligibility or payment from this record. Regards, Serg`;
      } else if (packet.classification?.intent === "troubleshooting") {
        draft = `I understand the node went offline${lower.includes("router") ? " after the router restart" : ""}. Please check that the Unetwork app is connected, the license remains bound, and background operation is allowed. If it still shows offline, email support@unetwork.io from your registered account address and include verified license ID ${license} with a screenshot of the current status. Regards, Serg`;
      } else if (packet.classification?.intent === "uptime_status") {
        draft = "Thanks for the update. I’m glad you shared the current app status. The provider’s current license record is a separate observation; an uptime period has not been supplied, so I cannot confirm a historical percentage. Regards, Serg";
      } else if (packet.classification?.intent === "device_setup" || packet.transcript.some(message => /second license/i.test(message.body))) {
        draft = "Thanks for sharing those details. One license is used per device. On a separate device, sign in with the same email. If another license is available on your account, it should appear in Work for binding. I cannot confirm a second license or device compatibility from these records. Regards, Serg";
      } else if (/\b(?:tasks?|calls?|scout|runner)\b/i.test(issue)) {
        draft = "Thanks for checking. Task and call availability depends on current demand, country, carrier, and plan eligibility. Please check the app each day and keep notifications on; I cannot promise a task or reward by a particular date. Regards, Serg";
      } else if (packet.context?.commitments?.length) {
        draft = "Thanks for following up. I can see we already shared troubleshooting guidance in this conversation. Please tell me what changed after that step so I can help with the next check. Regards, Serg";
      } else {
        draft = "Thanks for your message. I can review the verified license context here. Please tell me which specific status or period you want checked. Regards, Serg";
      }
      const citedPolicyIds = [...policyIds];
      return {
        draft, summary: issue.slice(0, 240) || "Synthetic conversation", confidence: "medium",
        intent: packet.classification?.intent ?? "general", citedPolicyIds,
        claimSupport: [],
        escalationRecommendation: { recommended: /withdraw|failed|missing/i.test(issue), reason: /withdraw|failed|missing/i.test(issue) ? "Official support should review account-specific records." : null },
      };
    },
  });
}
