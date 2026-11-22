import { z } from "zod";
import { readTool, licenseId } from "../lib/tools.ts";

export default readTool(
  "read_conversation",
  "The latest messages with one license's user, and whether a reply is possible.",
  z.object({ licenseId, conversationId: z.string().max(128).optional().describe("From list_messages, when known.") }),
);
