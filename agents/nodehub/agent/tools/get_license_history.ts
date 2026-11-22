import { z } from "zod";
import { readTool, licenseId } from "../lib/tools.ts";

export default readTool(
  "get_license_history",
  "One license's daily uptime and earnings.",
  z.object({ licenseId, days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)]).optional() }),
);
