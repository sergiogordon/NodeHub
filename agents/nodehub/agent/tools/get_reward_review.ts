import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_reward_review",
  "Summary of reward review cases that need attention.",
  z.object({}),
);
