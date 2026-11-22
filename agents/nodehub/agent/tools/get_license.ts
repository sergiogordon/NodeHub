import { z } from "zod";
import { readTool, licenseId } from "../lib/tools.ts";

export default readTool(
  "get_license",
  "One license's lease dates, revenue share, minimum uptime and lease default settings.",
  z.object({ licenseId, page: z.number().int().min(1).max(5001).optional().describe("The license's page value from search_licenses. Omit if unknown.") }),
);
