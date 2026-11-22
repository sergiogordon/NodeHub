// The agent project, NodeHub's agent API and the panel are released separately.
// This keeps their tool lists from drifting apart.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { AGENT_MODELS } from "../server/agent/config.mjs";
import { AGENT_READS } from "../server/agent/reads.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const tools = readdirSync(new URL("../agents/nodehub/agent/tools/", import.meta.url)).map(file => file.replace(/\.ts$/, "")).sort();
const tiers = read("agents/nodehub/agent/lib/tiers.ts");
const listed = tier => [...new RegExp(`${tier}: \\[([^\\]]*)\\]`).exec(tiers)[1].matchAll(/"([a-z_]+)"/g)].map(match => match[1]);

const ACTING = ["revoke_approved_leases", "send_prepared_action"];

test("every agent tool has a tier, and only two tools can act", () => {
  const read = listed("read"), prepare = listed("prepare"), approve = listed("approve");
  assert.deepEqual([...read, ...prepare, ...approve].sort(), tools);
  assert.deepEqual([...approve].sort(), ACTING);
  assert.deepEqual(prepare.sort(), ["prepare_lease_revoke", "prepare_queue_reply", "prepare_reply"]);
});

test("every read tool exists in NodeHub's catalogue, and the reverse", () => {
  const own = ["list_reply_queue", "search_knowledge", "ask_question", "check_inactive_licenses", "survey_inactive_licenses", "get_inactive_report"];
  assert.deepEqual(listed("read").filter(name => !own.includes(name)).sort(), Object.keys(AGENT_READS).sort());
  const direct = [...ACTING, ...own];
  for (const name of tools) if (!direct.includes(name)) assert.match(read(`agents/nodehub/agent/tools/${name}.ts`), new RegExp(`readTool\\(\\s*"${name}"`), name);
  assert.match(read("agents/nodehub/agent/tools/ask_question.ts"), /export default askQuestion/);
});

test("the agent has no shell, file, web or subagent tools, and denies unlisted ones", () => {
  const agent = read("agents/nodehub/agent/agent.ts");
  assert.match(agent, /defaultTools: false/);
  assert.match(agent, /tierOf\(toolName\) === null \? \{ type: "denied"/);
  assert.match(agent, /zeroDataRetention: true/);
  assert.doesNotMatch(tools.join(" "), /bash|read_file|write_file|web_|agent\b|glob|grep/);
  const entries = readdirSync(new URL("../agents/nodehub/agent/", import.meta.url));
  for (const banned of ["connections", "sandbox", "sandbox.ts", "subagents", "extensions", "memory"]) assert.ok(!entries.includes(banned), banned);
});

test("both acting tools recheck the stored action and always ask", () => {
  const policy = read("agents/nodehub/agent/lib/approval.ts");
  assert.match(policy, /check_action/);
  assert.match(policy, /"user-approval"/);
  assert.doesNotMatch(policy, /"approved"|never\(\)|once\(\)|not-applicable|always\(\)/);
  for (const name of ACTING) {
    const source = read(`agents/nodehub/agent/tools/${name}.ts`);
    assert.match(source, /approval: \{ request: checkedAction, prompt:/, name);
    assert.match(source, /from "\.\.\/lib\/approval\.ts"/, name);
    assert.doesNotMatch(source, /"approved"|never\(\)|once\(\)|not-applicable/, name);
  }
});

test("the lease tools keep their workflow shape: approval-gated end, bounded loops, no clock or environment in a body", () => {
  const revoke = read("agents/nodehub/agent/tools/revoke_approved_leases.ts"), check = read("agents/nodehub/agent/tools/check_inactive_licenses.ts");
  for (const source of [revoke, check]) {
    assert.match(source, /"use workflow"/);
    assert.match(source, /availableInSubagents: false/);
    assert.match(source, /MAX_STEPS/);
    assert.match(source, /abortSignal\.aborted/);
    assert.doesNotMatch(source, /Date\.|process\.env|Math\.random|randomUUID/);
  }
  assert.match(revoke, /run_lease_revoke/);
  assert.match(check, /approval: never\(\)/);
  assert.match(read("agents/nodehub/agent/lib/steps.ts"), /"use step"/);
});

test("the agent project holds no NodeHub credential", () => {
  const files = ["agent.ts", "lib/identity.ts", "lib/nodehub.ts", "lib/tools.ts", "hooks/usage.ts", "channels/eve.ts", "lib/approval.ts", "lib/steps.ts", "lib/wait.ts", "lib/refusal.ts", "tools/send_prepared_action.ts", "tools/revoke_approved_leases.ts", "tools/check_inactive_licenses.ts", "tools/ask_question.ts"].map(file => read(`agents/nodehub/agent/${file}`)).join("\n");
  const names = new Set([...files.matchAll(/process\.env\.([A-Z_]+)/g)].map(match => match[1]));
  assert.deepEqual([...names].sort(), ["EVE_DEV", "NODEHUB_AGENT_DEV_MODEL", "NODEHUB_AGENT_DEV_TOKEN", "NODEHUB_OIDC_TEAM", "NODEHUB_PROJECT_ID", "NODEHUB_PROJECT_NAME", "NODEHUB_URL", "VERCEL"]);
  assert.doesNotMatch(files, /from "\.\.\/\.\.\/\.\.\/|server\//);
});

test("the selectable models match on both sides, each with a fallback", () => {
  const agent = read("agents/nodehub/agent/agent.ts");
  const fallbacks = [...agent.matchAll(/"((?:anthropic|openai)\/[^"]+)": "/g)].map(match => match[1]);
  assert.deepEqual(fallbacks.sort(), AGENT_MODELS.map(model => model.id).sort());
});

test("the panel names every tool and never links or embeds what the agent says", () => {
  const chat = read("app/agent/agent-chat.tsx");
  for (const name of tools) assert.match(chat, new RegExp(`\\b${name}: \\[`), name);
  const markdown = read("app/agent/markdown.tsx");
  assert.doesNotMatch(markdown, /<a\b|<img\b|dangerouslySetInnerHTML|href=/);
});
