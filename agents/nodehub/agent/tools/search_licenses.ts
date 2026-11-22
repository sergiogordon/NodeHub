import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "search_licenses",
  "Find licenses by name, id or status. Returns up to 25 per page with lease, uptime and flag status, plus counts by status.",
  z.object({
    query: z.string().max(120).optional().describe("Part of a license name or id. Omit for all."),
    status: z.enum(["all", "reporting", "leased", "bound", "flagged", "transit"]).optional(),
    page: z.number().int().min(1).max(1000).optional(),
  }),
);
