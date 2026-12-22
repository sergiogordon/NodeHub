// Run the real Eve loop and tools with scripted model turns in a disposable
// project. The deployed agent never imports the fixture model.
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const cwd = mkdtempSync(".eve-test-");
try {
  for (const name of ["agent", "evals", "package.json", "tsconfig.json"]) {
    cpSync(name, resolve(cwd, name), { recursive: true });
  }
  cpSync("agent/agent.ts", resolve(cwd, "agent/base.ts"));
  writeFileSync(resolve(cwd, "agent/agent.ts"), `
import { defineAgent } from "eve";
import { mockModel } from "eve/evals";
import base from "./base.ts";

export default defineAgent({
  ...base,
  model: mockModel(({ lastUserMessage, toolResults }) => {
    if (lastUserMessage.includes("approval")) return "YES";
    if (!toolResults.length) return { toolCalls: [{ name: "get_overview", input: {} }] };
    const result = toolResults[0].output;
    return String(result?.data?.licenses?.total);
  }),
});
`);
  const result = spawnSync(resolve("node_modules/.bin/eve"), ["eval", "--strict"], {
    cwd, stdio: "inherit", env: { PATH: process.env.PATH, HOME: resolve(cwd), CI: "true" },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
