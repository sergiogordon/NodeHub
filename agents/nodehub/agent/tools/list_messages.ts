import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_messages",
  "Conversations with license users from the last 7 days, newest first, with unread counts.",
  z.object({ unreadOnly: z.boolean().optional() }),
);
