import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_fleet_performance",
  "Best or worst licenses by earnings over a period, with uptime and flags. Use it to find underperforming licenses.",
  z.object({
    sort: z.enum(["best", "worst"]).optional(),
    period: z.enum(["24h", "7d", "30d"]).optional(),
    leased: z.enum(["any", "leased", "unleased"]).optional(),
    limit: z.number().int().min(1).max(25).optional(),
  }),
);
