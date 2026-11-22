import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "survey_inactive_licenses",
  "Count the owner's leased licenses that could be inactive, for each definition of inactive, from account-wide totals. Cheap and read-only. These are upper limits, not proof. Always run it before checking.",
  z.object({ windowDays: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(120), z.literal(180)]).optional().describe("Days without activity. Default 90.") }),
);
