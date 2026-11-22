import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_overview",
  "Account overview: balance, pending and earned rewards, recent days, license counts and recent withdrawals.",
  z.object({}),
);
