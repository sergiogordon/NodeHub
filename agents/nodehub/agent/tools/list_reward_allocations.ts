import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_reward_allocations",
  "Individual reward allocations, newest first, up to 40 per page.",
  z.object({ page: z.number().int().min(1).max(500).optional() }),
);
