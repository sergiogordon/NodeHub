import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_withdrawals",
  "Past reward withdrawals with amount and status. Read-only.",
  z.object({}),
);
