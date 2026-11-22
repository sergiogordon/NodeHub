import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "list_license_groups",
  "License groups with how many licenses each holds.",
  z.object({}),
);
