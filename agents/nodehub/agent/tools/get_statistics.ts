import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_statistics",
  "Fleet totals: bound, leased, available to lease, flagged, average uptime, earnings by period, and withdrawal totals.",
  z.object({}),
);
