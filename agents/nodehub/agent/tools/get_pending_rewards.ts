import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_pending_rewards",
  "Rewards recorded but not yet available, by license.",
  z.object({}),
);
