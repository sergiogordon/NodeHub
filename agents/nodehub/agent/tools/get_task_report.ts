import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_task_report",
  "Rewards earned and pending by task for a period, in US Central time.",
  z.object({ window: z.enum(["1d", "7d", "30d", "all"]).optional() }),
);
