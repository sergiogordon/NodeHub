import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = ["src", "app", "dist", ".next/static"];
const forbiddenPatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/,
  /(?:api[_-]?key|secret|access[_-]?token|refresh[_-]?token)\s*[:=]\s*["'][^"']{12,}["']/i,
];

function filesUnder(root) {
  try {
    if (!statSync(root).isDirectory()) return [];
  } catch {
    return [];
  }

  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) files.push(...filesUnder(path));
    else if (stat.isFile()) files.push(path);
  }
  return files;
}

for (const root of roots) {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Missing scan input " + root);
}
const matches = [];
for (const file of roots.flatMap(filesUnder)) {
  const content = readFileSync(file, "utf8");
  if (forbiddenPatterns.some((pattern) => pattern.test(content))) matches.push(file);
}

if (matches.length > 0) {
  console.error(`Secret scan failed: ${matches.length} client artifact(s) matched a forbidden credential pattern.`);
  for (const file of matches) console.error(`- ${file}`);
  process.exitCode = 1;
} else {
  console.log(`Secret scan passed: ${roots.join(" and ")} contain no matching credentials.`);
}
