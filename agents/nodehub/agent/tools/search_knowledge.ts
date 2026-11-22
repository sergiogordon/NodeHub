import { z } from "zod";
import { readTool } from "../lib/tools.ts";

export default readTool(
  "search_knowledge",
  "The owner's published support policies and guides that match a question. Use before answering how something works.",
  z.object({ query: z.string().min(2).max(300) }),
);
