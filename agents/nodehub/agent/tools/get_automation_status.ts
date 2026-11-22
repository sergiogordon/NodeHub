import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_automation_status",
  "Whether NodeHub's background automations are on and when they last ran.",
  z.object({}),
);
