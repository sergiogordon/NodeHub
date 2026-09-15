import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  OCR_CI_MODEL,
  createIsolatedHome,
  removeIsolatedHome,
  writeOcrCiConfig,
} from "./ocr-ci-config.mjs";
import {
  REPORT_PATH,
  assertReportMatches,
  buildRunOutputs,
  buildReviewArgs,
  escapeCommandData,
  loadCiReport,
  sanitizeForCommandStream,
  summarizeRun,
  writeGithubOutputs,
} from "./ocr-ci-report.mjs";

const EXCLUDE = "package-lock.json,**/*.png,**/*.css,.opencodereview/**";

function envValue(name) {
  const value = process.env[name];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function resolveCommitSha(ref) {
  return execFileSync("git", ["rev-parse", `${ref}^{commit}`], { encoding: "utf8" }).trim();
}

function finish({ outputs = {}, summary = "", annotations = [], exitCode }) {
  for (const annotation of annotations) console.log(annotation);
  if (summary) {
    const safe = sanitizeForCommandStream(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${safe}\n`);
    console.log(safe);
  }
  writeGithubOutputs(outputs);
  process.exit(exitCode);
}

function failRun(message, detail) {
  const summary = [
    "## Open Code Review (CI)",
    "",
    `**${message}**`,
    ...(detail ? ["", "```", sanitizeForCommandStream(detail), "```"] : []),
  ].join("\n");
  finish({
    outputs: buildRunOutputs({ status: "error", exitCode: 1 }),
    summary,
    annotations: [`::error::${escapeCommandData(message)}`],
    exitCode: 1,
  });
}

const apiKey = envValue("DEEPSEEK_API_KEY");
const commit = envValue("OCR_COMMIT");
const from = envValue("OCR_FROM");
const to = envValue("OCR_TO");
const expectedHead = envValue("OCR_EXPECTED_HEAD");
const mergeGate = envValue("OCR_MERGE_GATE") === "true";
const allowEmptyReview = ["1", "true"].includes(envValue("OCR_ALLOW_EMPTY_REVIEW").toLowerCase());

if (!apiKey) {
  failRun("OCR review failed: DEEPSEEK_API_KEY is not configured for this run.");
}

let args;
try {
  args = buildReviewArgs({
    commit,
    from,
    to,
    model: OCR_CI_MODEL,
    reportPath: REPORT_PATH,
    exclude: EXCLUDE,
  });
} catch (error) {
  failRun("OCR review failed: could not resolve the review range.", error.message);
}

let isolatedHome = null;
let cliError = null;
let setupError = null;
try {
  isolatedHome = createIsolatedHome();
  writeOcrCiConfig(apiKey, isolatedHome);
  mkdirSync(".opencodereview/reports", { recursive: true });
  // Never let an earlier run's report stand in for this one.
  rmSync(REPORT_PATH, { force: true });
  try {
    execFileSync(join(process.cwd(), "node_modules/.bin/ocr"), args, {
      stdio: "inherit",
      env: { ...process.env, HOME: isolatedHome },
    });
  } catch (error) {
    cliError = error;
  }
} catch (error) {
  // Record and re-raise after the finally block: failRun exits the process, and
  // exiting from here would leak the run-scoped HOME holding the API key.
  setupError = error;
} finally {
  removeIsolatedHome(isolatedHome);
}

if (setupError) {
  failRun("OCR review failed before the CLI could run.", setupError.message);
}

if (!existsSync(REPORT_PATH)) {
  failRun("OCR review failed: the CLI produced no report file.", cliError ? String(cliError.message) : null);
}

let parsed;
try {
  parsed = loadCiReport(REPORT_PATH);
  assertReportMatches(parsed, { expectedHeadSha: expectedHead || resolveCommitSha(to || commit) });
} catch (error) {
  failRun("OCR review failed: the report could not be trusted.", error.message);
}

const result = summarizeRun(parsed, { mergeGate, allowEmptyReview });
const annotations = [...result.annotations];
let summary = result.summary;
let exitCode = result.exitCode;
let status = result.status;

if (cliError) {
  // Surface the CLI failure on every path, including runs that already exit 1
  // for a partial or not-reviewed result: the outputs must say what happened.
  exitCode = 1;
  status = "error";
  summary += `\n\n### CLI ERROR\n\nThe OCR CLI exited with an error:\n\n\`\`\`\n${cliError.message}\n\`\`\``;
  annotations.push("::error::OCR CLI exited with an error; treat this run as failed.");
}

// Outputs are derived from the final exit code, after any override, so an
// advisory run and a failed run can never advertise the same gate state.
finish({
  outputs: buildRunOutputs({
    status,
    exitCode,
    filesReviewed: parsed.filesReviewed,
    blocking: parsed.blocking.length,
    partial: parsed.partial,
  }),
  summary,
  annotations,
  exitCode,
});
