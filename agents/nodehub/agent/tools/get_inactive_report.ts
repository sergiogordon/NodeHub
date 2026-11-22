import { z } from "zod";
import { readTool } from "../lib/tools.ts";

const verdicts = ["eligible", "license_pass_lease", "license_pass_status_unknown", "early_match_claim_paid_or_qualified", "early_match_claim_open", "early_match_claim_needs_review", "claim_status_unknown", "not_leased", "already_ended", "lease_start_unknown", "lease_too_recent", "lease_details_unavailable", "checkin_unreadable", "evidence_insufficient", "evidence_conflict", "upstream_error", "not_found", "not_inactive", "prior_attempt_unresolved", "prior_attempt_unknown", "lease_changed", "activity_resumed"] as const;

export default readTool(
  "get_inactive_report",
  "Read a review's totals, what was held back and why, how it was proven, and a page of named licenses with one outcome. Read-only. The totals are the answer; name licenses only when asked.",
  z.object({
    reviewId: z.string().min(1).max(64).describe("Review id exactly as returned by the survey."),
    verdict: z.enum(verdicts).optional().describe("Which outcome to list. Default: the inactive ones."),
    after: z.string().min(1).max(128).optional().describe("Continue after this license id, from a previous page."),
  }),
);
