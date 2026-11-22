import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "prepare_queue_reply",
  "Prepare a decision on one queued reply draft: send it, send it with changed text, or reject it. Changes nothing until the owner approves.",
  z.object({
    queueId: z.string().min(1).max(128),
    decision: z.enum(["send", "reject"]),
    body: z.string().max(4000).optional().describe("Replacement text. Omit to send the draft as written."),
  }),
);
