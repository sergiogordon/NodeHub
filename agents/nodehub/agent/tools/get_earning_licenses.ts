import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_earning_licenses",
  "How many licenses earned in the last 24 hours, 7 days and 30 days, with recent daily history.",
  z.object({}),
);
