import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_license_passes",
  "License Pass dispensers with their state and expiry.",
  z.object({}),
);
