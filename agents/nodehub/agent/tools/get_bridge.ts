import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_bridge",
  "Bridge status: assets in transit and recent requests. Read-only.",
  z.object({}),
);
