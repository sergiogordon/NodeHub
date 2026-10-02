import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
const OCR_CLI = join(process.cwd(), "node_modules/@alibaba-group/open-code-review/bin/ocr.js");
import {
  OCR_CI_MODEL,
  OCR_PROVIDER,
  createIsolatedHome,
  removeIsolatedHome,
  writeOcrCiConfig,
} from "./ocr-ci-config.mjs";
import {
  REPORT_PATH,
  assertReportMatches,
  buildNotApplicableNotice,
  buildNotApplicableSummary,
  buildPreviewArgs,
  buildRunOutputs,
  buildReviewArgs,
  escapeCommandData,
  evaluatePreviewScope,
  loadCiReport,
  previewScopeFailure,
  redactPreviewDiagnostic,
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

function failRun(message, detail, status = "error") {
  const summary = [
    "## Open Code Review (CI)",
    "",
    `**${message}**`,
    ...(detail ? ["", "```", sanitizeForCommandStream(detail), "```"] : []),
  ].join("\n");
  finish({
    outputs: buildRunOutputs({ status, exitCode: 1 }),
    summary,
    annotations: [`::error::${escapeCommandData(message)}`],
    exitCode: 1,
  });
}

/**
 * Enumerate the review's file set before spending a model call on it.
 *
 * The preview is a dry run of the same range, so it answers "does this range
 * contain anything to review?" without an LLM call of its own. Anything that
 * prevents a trustworthy answer (the command failing, output that is not JSON,
 * a payload that does not match the documented shape) is reported as a failure:
 * a scope check that cannot be read must never be taken for "nothing to review".
 */
/**
 * Read the preview payload from captured stdout.
 *
 * The strict parse comes first: bare JSON is what the CLI emits. A banner or a
 * progress line ahead of the payload is tolerated by falling back to the first
 * "{" through the last "}", and anything that still does not parse throws, so a
 * parse failure can never fall through to "nothing to review".
 */
function parsePreviewJson(stdout) {
  const text = String(stdout ?? "");
  try {
    return JSON.parse(text);
  } catch (strictError) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) throw strictError;
    return JSON.parse(text.slice(start, end + 1));
  }
}

/**
 * One-line failure reason for a preview that could not be read. The child's
 * stderr is attacker-influenced output that would land in the step summary, so
 * it is quoted only through redactPreviewDiagnostic; the status or signal
 * identifies the failure.
 */
function describePreviewFailure(result, secret) {
  const how = typeof result.status === "number"
    ? `exit status ${result.status}`
    : result.signal
      ? `signal ${result.signal}`
      : "no exit status";
  const detail = result.stderr || (result.error ? result.error.message : "") || result.stdout;
  const excerpt = redactPreviewDiagnostic(detail, secret);
  return `the OCR scope preview could not run (${how})${excerpt ? `: ${excerpt}` : ""}`;
}

function readScopePreview(args, home, secret) {
  const result = spawnSync(process.execPath, [OCR_CLI, ...args], {
    encoding: "utf8",
    // The preview makes no model call, so it is handed no credentials: only
    // PATH (the CLI's `env node` shebang), the run-scoped HOME the CLI reads
    // through os.homedir(), and OCR_NO_UPDATE, which skips the CLI's background
    // update check (node_modules/@alibaba-group/open-code-review/bin/ocr.js:89).
    env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}), OCR_NO_UPDATE: "1" },
    // A file list for a very large range can be big; the default 1MB pipe
    // buffer would turn a long push into a spurious scope failure.
    maxBuffer: 16 * 1024 * 1024,
  });
  // stdout and stderr stay separate: stdout is the payload, and stderr is only
  // ever read through the redacting, bounded excerpt below.
  if (result.error || result.status !== 0 || typeof result.stdout !== "string") {
    return previewScopeFailure(describePreviewFailure(result, secret));
  }
  try {
    return evaluatePreviewScope(parsePreviewJson(result.stdout));
  } catch (error) {
    return previewScopeFailure(
      `the OCR scope preview did not return JSON (${redactPreviewDiagnostic(error.message, secret)})`,
    );
  }
}

const apiKey = envValue("OPENCODE_GO_API_KEY");
const commit = envValue("OCR_COMMIT");
const from = envValue("OCR_FROM");
const to = envValue("OCR_TO");
const expectedHead = envValue("OCR_EXPECTED_HEAD");
const mergeGate = envValue("OCR_MERGE_GATE") === "true";
const allowEmptyReview = ["1", "true"].includes(envValue("OCR_ALLOW_EMPTY_REVIEW").toLowerCase());

if (!apiKey) {
  failRun("OCR review failed: OPENCODE_GO_API_KEY is not configured for this run.");
}

let args;
let previewArgs;
try {
  const range = { commit, from, to, model: OCR_CI_MODEL, provider: OCR_PROVIDER, exclude: EXCLUDE };
  args = buildReviewArgs({ ...range, reportPath: REPORT_PATH });
  previewArgs = buildPreviewArgs(range);
} catch (error) {
  failRun("OCR review failed: could not resolve the review range.", error.message);
}

let isolatedHome = null;
let cliError = null;
let setupError = null;
let scope = null;
try {
  isolatedHome = createIsolatedHome();
  writeOcrCiConfig(apiKey, isolatedHome);
  mkdirSync(".opencodereview/reports", { recursive: true });
  // Never let an earlier run's report stand in for this one.
  rmSync(REPORT_PATH, { force: true });
  // Scope first. Only a range that actually contains code reaches the review,
  // and the preview itself makes no model call, so this cannot cost anything.
  scope = readScopePreview(previewArgs, isolatedHome, apiKey);
  if (scope.outcome === "review") {
    try {
      execFileSync(process.execPath, [OCR_CLI, ...args], {
        stdio: "inherit",
        env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
      });
    } catch (error) {
      cliError = error;
    }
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

if (scope.outcome === "fail") {
  if (scope.code === "empty_range") {
    failRun(
      "OCR review failed: NOT REVIEWED - the resolved range contains no changed files.",
      "A range that resolves to zero changed files means the range itself is suspect. Nothing was reviewed and this is not a clean result. OCR_ALLOW_EMPTY_REVIEW does not apply here: the review CLI never ran, so there is no report for it to override.",
      "not_reviewed",
    );
  }
  failRun("OCR review failed: the review scope preview could not be trusted.", scope.reason);
}

if (scope.outcome === "not_applicable") {
  finish({
    outputs: buildRunOutputs({ status: "not_applicable", exitCode: 0 }),
    summary: buildNotApplicableSummary(scope),
    annotations: [`::notice::${escapeCommandData(buildNotApplicableNotice(scope))}`],
    exitCode: 0,
  });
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
