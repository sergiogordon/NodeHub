import { z } from "zod";
import { licenseId, readTool } from "../lib/tools.ts";

// Freezes the list in NodeHub. Ending leases needs revoke_approved_leases and the owner's approval.
export default readTool(
  "prepare_lease_revoke",
  "Prepare ending the leases of the inactive licenses in a finished, recent review. Ends nothing. Only when the owner asked to end leases. Then call revoke_approved_leases at once.",
  z.object({
    reviewId: z.string().min(1).max(64).describe("Review id exactly as returned by the survey."),
    limit: z.number().int().min(1).max(1000).optional().describe("End at most this many. Default: all, up to 1000."),
    licenseIds: z.array(licenseId).min(1).max(200).optional().describe("Only these licenses, each of which must be inactive in the review."),
  }),
);
