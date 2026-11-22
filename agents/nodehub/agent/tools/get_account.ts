import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "get_account",
  "Account status: KYC, messaging opt-in, unread messages and default lease settings.",
  z.object({}),
);
