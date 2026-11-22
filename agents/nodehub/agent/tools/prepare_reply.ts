import { z } from "zod";
import { licenseId, readTool } from "../lib/tools.ts";

// Saves the proposal in NodeHub. Sending needs send_prepared_action and the owner's approval.
export default readTool(
  "prepare_reply",
  "Prepare a reply to one license's user, in their existing conversation. Sends nothing. Read the conversation first.",
  z.object({ licenseId, body: z.string().min(1).max(4000).describe("The complete message, exactly as it should be sent.") }),
);
