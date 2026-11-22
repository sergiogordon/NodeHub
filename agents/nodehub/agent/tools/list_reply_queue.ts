import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_reply_queue",
  "Reply drafts NodeHub prepared that wait for the owner's decision.",
  z.object({}),
);
