import { appendFileSync, readFileSync } from "node:fs";
import { OCR_PROVIDER } from "./ocr-ci-config.mjs";

export const BLOCKING_SEVERITIES = new Set(["critical", "high"]);
export const KNOWN_SEVERITIES = ["critical", "high", "medium", "low"];
export const REVIEWED_STATUSES = new Set(["complete", "ok", "success"]);
export const KNOWN_STATUSES = new Set([...REVIEWED_STATUSES, "skipped", "partial"]);
export const COMPLETE_TERMINAL_STATES = new Set(["complete"]);
export const PARTIAL_TERMINAL_STATES = new Set(["partial", "failed", "error", "incomplete"]);
export const REPORT_PATH = ".opencodereview/reports/ci-review.json";

/**
 * GitHub caps repository_dispatch client_payload at 10 top-level properties
 * and 64KB total, so payloads are shaped around that limit.
 */
export const DISPATCH_MAX_TOP_LEVEL = 10;
export const DISPATCH_MAX_BYTES = 64000;

function fail(message) {
  throw new Error(`OCR report validation failed: ${message}`);
}

function requireInteger(value, name, { min = 0 } = {}) {
  if (!Number.isInteger(value) || value < min) fail(`${name} must be an integer >= ${min}`);
  return value;
}

/**
 * The CLI reports file-level comments with start_line 0, which is valid and
 * means "no specific line". Normalize 0 (and absent values) to null so
 * annotations fall back to line 1 instead of rejecting the report.
 */
function optionalLine(value, name) {
  if (value === undefined || value === null) return null;
  const line = requireInteger(value, name, { min: 0 });
  return line === 0 ? null : line;
}

function normalizeComment(comment, index) {
  if (!comment || typeof comment !== "object" || Array.isArray(comment)) {
    fail(`comments[${index}] must be an object`);
  }
  if (typeof comment.severity !== "string" || !KNOWN_SEVERITIES.includes(comment.severity)) {
    fail(`comments[${index}].severity ${JSON.stringify(comment.severity)} is not one of ${KNOWN_SEVERITIES.join(", ")}`);
  }
  if (comment.content !== undefined && typeof comment.content !== "string") {
    fail(`comments[${index}].content must be a string`);
  }
  if (comment.path !== undefined && comment.path !== null && typeof comment.path !== "string") {
    fail(`comments[${index}].path must be a string`);
  }
  return {
    severity: comment.severity,
    path: typeof comment.path === "string" ? comment.path : null,
    content: comment.content ?? "",
    start_line: optionalLine(comment.start_line ?? comment.line, `comments[${index}].start_line`),
    end_line: optionalLine(comment.end_line, `comments[${index}].end_line`),
    category: typeof comment.category === "string" ? comment.category : null,
  };
}

/**
 * The CLI can exit 0 with partial results (for example when a group fails or
 * the token budget stops dispatch), so coverage is read from the manifest
 * instead of trusting the exit code.
 */
function readCoverage(manifest) {
  const coverage = manifest?.coverage;
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) {
    fail("report.manifest.coverage must be an object");
  }
  const lists = {};
  for (const key of ["selected", "completed"]) {
    if (!Array.isArray(coverage[key])) fail(`report.manifest.coverage.${key} must be an array`);
    lists[key] = coverage[key];
  }
  for (const key of ["reused", "failed", "waived"]) {
    const value = coverage[key];
    if (value !== undefined && !Array.isArray(value)) fail(`report.manifest.coverage.${key} must be an array`);
    lists[key] = value ?? [];
  }

  const identity = item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    if (typeof item.item_id === "string" && item.item_id) return item.item_id;
    if (typeof item.path === "string" && item.path) return `path:${item.path}`;
    return null;
  };
  const identifyBucket = (items, label) => {
    const bucketSeen = new Set();
    return items.map((item, index) => {
      const id = identity(item);
      if (!id) fail(`report.manifest.coverage.${label}[${index}] has no item_id or path; cannot verify coverage`);
      if (bucketSeen.has(id)) {
        fail(`report.manifest.coverage.${label} repeats ${id}; each selected file may appear only once per coverage bucket`);
      }
      bucketSeen.add(id);
      return id;
    });
  };

  const selected = identifyBucket(lists.selected, "selected");
  const accounted = new Set();
  for (const [items, label] of [
    [lists.completed, "completed"],
    [lists.reused, "reused"],
    [lists.waived, "waived"],
  ]) {
    for (const id of identifyBucket(items, label)) {
      if (accounted.has(id)) {
        fail(`report.manifest.coverage lists ${id} in more than one of completed, reused, and waived`);
      }
      accounted.add(id);
    }
  }
  const missing = selected.filter(id => !accounted.has(id));

  return {
    selected: selected.length,
    completed: lists.completed.length,
    reused: lists.reused.length,
    failed: lists.failed.length,
    waived: lists.waived.length,
    missing: missing.length,
    partial: lists.failed.length > 0 || missing.length > 0,
  };
}

/**
 * Validate an OCR report before anyone treats it as a review result.
 *
 * Fail-closed: unknown statuses or severities, missing counts, and non-array
 * comment lists throw instead of quietly producing a "no findings" verdict.
 */
export function parseCiReport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("report must be a JSON object");
  const status = typeof raw.status === "string" ? raw.status.trim() : "";
  if (!status) fail("report.status must be a non-empty string");
  if (!KNOWN_STATUSES.has(status)) {
    fail(`report.status ${JSON.stringify(status)} is unknown; refusing to treat it as a review result`);
  }
  if (!raw.summary || typeof raw.summary !== "object" || Array.isArray(raw.summary)) {
    fail("report.summary must be an object");
  }
  const filesReviewed = requireInteger(raw.summary.files_reviewed, "summary.files_reviewed");
  if (!Array.isArray(raw.comments)) fail("report.comments must be an array");
  const comments = raw.comments.map(normalizeComment);

  let terminalState = null;
  let manifestInput = null;
  let coverage = null;
  if (raw.manifest !== undefined) {
    if (!raw.manifest || typeof raw.manifest !== "object" || Array.isArray(raw.manifest)) {
      fail("report.manifest must be an object when present");
    }
    if (typeof raw.manifest.terminal_state !== "string" || !raw.manifest.terminal_state) {
      fail("report.manifest.terminal_state must be a non-empty string");
    }
    terminalState = raw.manifest.terminal_state;
    if (raw.manifest.input && typeof raw.manifest.input === "object" && !Array.isArray(raw.manifest.input)) {
      manifestInput = raw.manifest.input;
    }
    coverage = readCoverage(raw.manifest);
  }

  const bySeverity = Object.fromEntries(
    KNOWN_SEVERITIES.map(severity => [severity, comments.filter(comment => comment.severity === severity).length]),
  );
  const blocking = comments.filter(comment => BLOCKING_SEVERITIES.has(comment.severity));
  const fullyAccountedCache =
    coverage !== null && coverage.selected > 0 && !coverage.partial;
  const notReviewed =
    status === "skipped" ||
    terminalState === "skipped" ||
    (filesReviewed === 0 && !fullyAccountedCache);
  if (
    terminalState &&
    !COMPLETE_TERMINAL_STATES.has(terminalState) &&
    !PARTIAL_TERMINAL_STATES.has(terminalState) &&
    terminalState !== "skipped"
  ) {
    fail(`report.manifest.terminal_state ${JSON.stringify(terminalState)} is not a recognised review outcome`);
  }
  if (!notReviewed && coverage === null) {
    fail("report.manifest.coverage is missing; cannot confirm the review covered every selected file");
  }
  // Partial coverage is never excused by a skipped/empty label: the empty
  // override must not be able to accept a report with failed file groups.
  const partial = Boolean(
    status === "partial" ||
      coverage?.partial ||
      (terminalState && PARTIAL_TERMINAL_STATES.has(terminalState)),
  );

  return {
    report: raw,
    status,
    terminalState,
    manifestInput,
    coverage,
    filesReviewed,
    comments,
    bySeverity,
    blocking,
    notReviewed,
    partial,
    message: typeof raw.message === "string" ? raw.message : null,
    sessionId: typeof raw.session_id === "string" ? raw.session_id : null,
    model: typeof raw.llm?.model === "string" ? raw.llm.model : null,
    configHash: typeof raw.manifest?.execution?.runtime_config_sha256 === "string"
      ? raw.manifest.execution.runtime_config_sha256
      : null,
  };
}

export function loadCiReport(path = REPORT_PATH) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`cannot read ${path} (${error.message})`);
  }
  return parseCiReport(raw);
}

/**
 * Stale-report guard: the manifest records the revision the CLI actually
 * reviewed, so a leftover report from an earlier run cannot be reported as
 * this run's result.
 */
export function assertReportMatches(parsed, { expectedHeadSha } = {}) {
  if (!expectedHeadSha) return;
  const input = parsed?.manifestInput;
  if (!input) fail("report.manifest.input is missing; cannot verify which revision was reviewed");
  const head = typeof input.resolved_head === "string" ? input.resolved_head : null;
  if (!head) fail("report.manifest.input.resolved_head is missing; cannot verify the reviewed revision");
  if (head !== expectedHeadSha) {
    fail(`report reviewed ${head} but this run expects ${expectedHeadSha} (stale or mismatched report)`);
  }
}

/**
 * Finding text is model output derived from repository files, and it reaches
 * two rendered Markdown sinks: the pull-request comment and the workflow step
 * summary. Backticks, raw HTML, and image syntax must therefore not survive
 * the inline code span. Entities keep the visible text unchanged (`&lt;` still
 * reads as `<`) while removing the markup meaning.
 *
 * Line breaks are flattened first: git permits newlines in filenames, so a
 * path like "evil\n## Injected" would otherwise close the code span and start
 * a new Markdown line (or a heading) in the rendered summary. Plain `\r`/`\n`
 * is not the whole class: git allows any byte but NUL and `/`, so the Unicode
 * line and paragraph separators (U+2028/U+2029), NEL (U+0085), and the vertical
 * tab and form feed controls are folded in the same pass. Only values that
 * already carried a separator change; ordinary text renders exactly as before.
 */
export function escapeMarkdownInline(value) {
  return String(value ?? "")
    .replace(/[\r\n\v\f\u2028\u2029\u0085]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "'")
    .replace(/!\[/g, "!\\[");
}

/** Longest excerpt redactPreviewDiagnostic returns, elision marker included. */
export const PREVIEW_DIAGNOSTIC_LIMIT = 300;
const PREVIEW_DIAGNOSTIC_ELISION = " [...]";
const PREVIEW_DIAGNOSTIC_REDACTED = "[REDACTED]";

/**
 * Turn captured child output into a single-line, safely publishable excerpt.
 *
 * The scope preview's stderr is attacker-influenced text (a replaced or
 * corrupted CLI, a hostile rule file), and it reaches the step summary and the
 * PR comment, so it is never published raw: the caller's secret is removed
 * wherever it appears, `sk-` style tokens are masked even when the key is
 * unknown, line breaks are flattened so the excerpt can never start a new
 * Markdown line, and the result is capped at `limit` characters with a visible
 * `" [...]"` marker when anything was dropped. Total: never throws.
 */
export function redactPreviewDiagnostic(text, secret, { limit = PREVIEW_DIAGNOSTIC_LIMIT } = {}) {
  const value = String(text ?? "");
  const key = typeof secret === "string" ? secret.trim() : "";
  const literalRedacted = key ? value.split(key).join(PREVIEW_DIAGNOSTIC_REDACTED) : value;
  const collapsed = literalRedacted
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, PREVIEW_DIAGNOSTIC_REDACTED)
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= limit) return collapsed;
  const keep = Math.max(0, limit - PREVIEW_DIAGNOSTIC_ELISION.length);
  return `${collapsed.slice(0, keep).trimEnd()}${PREVIEW_DIAGNOSTIC_ELISION}`;
}

/** One rendered finding line for a Markdown body (PR comment or step summary). */
export function formatFindingLine(finding, limit) {
  const path = escapeMarkdownInline(finding?.path ?? "unknown");
  const line = finding?.start_line ?? 1;
  const text = escapeMarkdownInline((finding?.content ?? "").replace(/\s+/g, " ").trim().slice(0, limit)) || "(no text)";
  return `- **${finding?.severity}** \`${path}:${line}\` - ${text}`;
}

export function formatFinding(comment) {
  return formatFindingLine(comment, 240);
}

export function escapeCommandData(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

export function escapeCommandProperty(value) {
  return escapeCommandData(value)
    .replace(/:/g, "%3A")
    .replace(/,/g, "%2C");
}

export function workflowAnnotation(comment) {
  const path = comment.path ?? "unknown";
  const line = comment.start_line ?? 1;
  const title = `OCR ${comment.severity}`;
  const text = String(comment.content ?? "").replace(/\r/g, "").split("\n")[0].slice(0, 200);
  return `::error file=${escapeCommandProperty(path)},line=${escapeCommandProperty(line)},title=${escapeCommandProperty(title)}::${escapeCommandData(text)}`;
}

export function buildAgentPayload({ report, blocking, bySeverity, github, review }) {
  const reviewStatus = review?.status ?? "unknown";
  const notReviewed = reviewStatus === "not_reviewed";
  const partial = reviewStatus === "partial";
  return {
    version: 1,
    event: notReviewed
      ? "ocr.not_reviewed"
      : partial
        ? "ocr.partial_review"
        : blocking.length
          ? "ocr.findings.critical_high"
          : "ocr.findings.clear",
    github: {
      repository: github?.repository ?? null,
      ref: github?.ref ?? null,
      sha: github?.sha ?? null,
      run_id: github?.run_id ?? null,
      run_url: github?.run_url ?? null,
      pull_request: github?.pull_request ?? null,
    },
    review: {
      status: reviewStatus,
      files_reviewed: review?.files_reviewed ?? report?.summary?.files_reviewed ?? null,
      terminal_state: review?.terminal_state ?? null,
      partial: review?.partial ?? false,
      coverage: review?.coverage ?? null,
      range: report?.manifest?.input ?? null,
    },
    ocr: {
      session_id: report?.session_id ?? null,
      model: report?.llm?.model ?? null,
      files_reviewed: report?.summary?.files_reviewed ?? null,
      report_artifact: `ocr-ci-review-${github?.run_id ?? "unknown"}`,
    },
    summary: bySeverity,
    findings: blocking.map(comment => ({
      severity: comment.severity,
      category: comment.category ?? null,
      path: comment.path ?? null,
      start_line: comment.start_line ?? null,
      end_line: comment.end_line ?? null,
      content: comment.content ?? null,
    })),
    agent_instructions: notReviewed
      ? [
          "The OCR review did not run for this revision; this is not a clean result.",
          "Check the review job summary (empty range, excluded files, or missing key) and re-run before trusting the diff.",
        ]
      : partial
        ? [
            "The OCR review was incomplete (some file groups failed); this is not a clean result.",
            "Re-run the review for the same range before treating the diff as reviewed.",
            "Findings listed below only cover the file groups that completed.",
          ]
        : blocking.length
          ? [
              "Read critical/high findings below (full JSON in workflow artifact ci-review.json).",
              "Fix only real defects; triage overstated items in alibaba-findings.md.",
              "Run npm test and npm run ocr:review locally on the diff.",
              "Land the fix on main; the next nightly review covers it, or force one sooner with a workflow_dispatch supplying from and to.",
            ]
          : [],
  };
}

/**
 * Trim a payload to the repository_dispatch limits (10 top-level properties,
 * 64KB). The full payload stays in the workflow artifact.
 */
export function buildDispatchPayload(payload, { maxFindings = 25, maxContent = 400, maxBytes = DISPATCH_MAX_BYTES } = {}) {
  const compact = {
    ...payload,
    findings: (payload.findings ?? []).slice(0, maxFindings).map(finding => ({
      ...finding,
      content: typeof finding.content === "string" ? finding.content.slice(0, maxContent) : null,
    })),
  };
  const size = () => Buffer.byteLength(JSON.stringify(compact), "utf8");
  while (compact.findings.length > 0 && size() > maxBytes) compact.findings.pop();
  const topLevel = Object.keys(compact);
  if (topLevel.length > DISPATCH_MAX_TOP_LEVEL) {
    throw new Error(
      `repository_dispatch payload has ${topLevel.length} top-level properties; GitHub allows ${DISPATCH_MAX_TOP_LEVEL}`,
    );
  }
  if (size() > maxBytes) {
    throw new Error("repository_dispatch payload still exceeds the 64KB GitHub limit after trimming findings");
  }
  return compact;
}

export function buildPrComment(payload) {
  if (payload.event === "ocr.findings.clear") return null;
  const github = payload.github ?? {};
  const lines = ["<!-- ocr-agent-handoff:v1 -->"];

  if (payload.event === "ocr.not_reviewed") {
    lines.push(
      "## OCR review did not run",
      "",
      `Workflow run: ${github.run_url ?? "(unknown)"}`,
      `Files reviewed: ${payload.review?.files_reviewed ?? 0}`,
      `Status: \`${payload.review?.status ?? "not_reviewed"}\``,
      "",
      "No files were reviewed, so this is **not** a clean result. Open the workflow summary to see why the range was empty.",
    );
    return lines.join("\n");
  }

  if (payload.event === "ocr.partial_review") {
    const coverage = payload.review?.coverage ?? {};
    lines.push(
      "## OCR review was partial",
      "",
      `Workflow run: ${github.run_url ?? "(unknown)"}`,
      `Reviewed ${(coverage.completed ?? 0) + (coverage.reused ?? 0)} of ${coverage.selected ?? 0} selected file(s)`,
      `(${coverage.failed ?? 0} failed, ${coverage.waived ?? 0} waived).`,
      "",
      "Partial results are **not** a clean result. Re-run the review before trusting this diff.",
    );
    if (payload.findings.length) {
      lines.push(
        "",
        "### Findings from reviewed files (critical/high)",
        "",
        ...payload.findings.slice(0, 25).map(finding => formatFindingLine(finding, 200)),
      );
    }
    return lines.join("\n");
  }

  lines.push(
    "## OCR agent handoff",
    "",
    `Workflow run: ${github.run_url ?? "(unknown)"}`,
    `Session: \`${payload.ocr?.session_id ?? "unknown"}\``,
    `Critical/high: **${payload.findings.length}** (critical ${payload.summary.critical}, high ${payload.summary.high})`,
    "",
    "### Findings (critical/high)",
    "",
    ...payload.findings.slice(0, 25).map(finding => formatFindingLine(finding, 200)),
  );
  if (payload.findings.length > 25) {
    lines.push("", `_...${payload.findings.length - 25} more in artifact \`${payload.ocr.report_artifact}\`._`);
  }
  lines.push("", "### Agent instructions", "", ...payload.agent_instructions.map(line => `- ${line}`));
  lines.push(
    "",
    "Payload schema: `.opencodereview/reports/ci-agent-payload.json` in the workflow artifact `ocr-agent-handoff-<run_id>`.",
  );
  return lines.join("\n");
}

export function writeGithubOutputs(outputs, { path = process.env.GITHUB_OUTPUT, append = appendFileSync, log = console.log } = {}) {
  const entries = Object.entries(outputs).map(([name, value]) => [name, String(value ?? "").replace(/[\r\n]+/g, " ")]);
  if (path) {
    append(path, `${entries.map(([name, value]) => `${name}=${value}`).join("\n")}\n`);
    return;
  }
  for (const [name, value] of entries) log(sanitizeForCommandStream(`output ${name}=${value}`));
}

/**
 * Output map for the review step. `gate` reflects the run's final exit code so
 * an error, partial, or not-reviewed exit can never be reported as a passed
 * gate; gateFailed keeps the narrower "merge gate blocked on findings" meaning.
 */
export function buildRunOutputs({
  status,
  exitCode,
  filesReviewed = 0,
  blocking = 0,
  partial = false,
}) {
  return {
    status,
    gate: exitCode === 0 ? "passed" : "failed",
    files_reviewed: String(filesReviewed),
    blocking: String(blocking),
    partial: String(partial),
  };
}

/**
 * Workflow commands are parsed from any log line, so text that originated
 * outside this script must never reach stdout with a leading "::".
 */
export function sanitizeForCommandStream(text) {
  return String(text ?? "")
    .split("\n")
    .map(line => (line.startsWith("::") ? ` ${line}` : line))
    .join("\n");
}

/**
 * Flags shared by the review and the pre-review scope preview. Both invocations
 * must describe exactly the same range, rule set, and exclusions, so the flag
 * list lives here once: the preview can then never disagree with the review it
 * is deciding whether to run.
 */
function buildReviewBaseArgs({ commit, from, to, model, exclude, output, provider = OCR_PROVIDER }) {
  if (!model) throw new Error("OCR review args require a model id");
  const args = [
    "review",
    "--format",
    "json",
    "--audience",
    "agent",
  ];
  if (output) args.push("--output", output);
  args.push(
    "--background-file",
    ".opencodereview/background.md",
    "--rule",
    ".opencodereview/rule.json",
    "--concurrency",
    "4",
    "--provider",
    provider,
    "--model",
    model,
  );
  if (exclude) args.push("--exclude", exclude);
  if (commit) args.push("--commit", commit);
  else if (from && to) args.push("--from", from, "--to", to);
  else throw new Error("Set OCR_COMMIT or both OCR_FROM and OCR_TO");
  return args;
}

export function buildReviewArgs({ commit, from, to, model, reportPath = REPORT_PATH, exclude, provider }) {
  return buildReviewBaseArgs({ commit, from, to, model, exclude, output: reportPath, provider });
}

/**
 * Args for the scope preview: the same review, minus the report, plus
 * `--preview`. The CLI answers with the file set it would review and makes no
 * model call, so this costs nothing and needs no key of its own.
 */
export function buildPreviewArgs({ commit, from, to, model, exclude, provider }) {
  return [...buildReviewBaseArgs({ commit, from, to, model, exclude, provider }), "--preview"];
}

/** Single shape for every scope-preview result, so callers can rely on the keys. */
function previewResult(outcome, code, extra = {}) {
  return {
    outcome,
    code,
    reason: null,
    files: [],
    totalFiles: null,
    reviewableCount: null,
    excludedCount: null,
    ...extra,
  };
}

/**
 * Fail-closed result for a preview that cannot be read: the command failed, the
 * output was not JSON, or the payload did not match the documented shape.
 */
export function previewScopeFailure(reason) {
  return previewResult("fail", "invalid_preview", { reason });
}

/**
 * Decide what a resolved range means before any review runs.
 *
 * Pure and total: every payload is either understood or reported as `fail`, so
 * an unreadable preview can never be mistaken for "nothing to review".
 *
 * - `review`: the range has code in it; run the review exactly as before.
 * - `not_applicable`: the range has changed files, but every one of them is
 *   outside the review scope, so there is no code to review.
 * - `fail`: the payload is malformed (`invalid_preview`) or the range resolved
 *   to no changed files at all (`empty_range`).
 *
 * `code` carries that distinction for callers that report the failure
 * differently; `outcome` is the only value the decision turns on.
 */
export function evaluatePreviewScope(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return previewScopeFailure("preview output must be a JSON object");
  }
  if (!Array.isArray(raw.files)) return previewScopeFailure("preview.files must be an array");
  const counts = {};
  for (const key of ["total_files", "reviewable_count", "excluded_count"]) {
    if (!Number.isInteger(raw[key]) || raw[key] < 0) {
      return previewScopeFailure(`preview.${key} must be an integer >= 0`);
    }
    counts[key] = raw[key];
  }

  const files = [];
  for (const [index, entry] of raw.files.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return previewScopeFailure(`preview.files[${index}] must be an object`);
    }
    files.push({
      path: typeof entry.path === "string" && entry.path ? entry.path : null,
      status: typeof entry.status === "string" && entry.status ? entry.status : null,
      excludeReason: typeof entry.exclude_reason === "string" && entry.exclude_reason ? entry.exclude_reason : null,
      willReview: entry.will_review === true,
    });
  }

  const { total_files: totalFiles, reviewable_count: reviewableCount, excluded_count: excludedCount } = counts;
  const totals = { files, totalFiles, reviewableCount, excludedCount };

  if (reviewableCount > 0) return previewResult("review", "review", totals);
  // A resolved range with no changed files means range resolution is suspect,
  // so it stays a hard failure whatever else the payload says.
  if (totalFiles === 0) {
    return previewResult("fail", "empty_range", {
      ...totals,
      reason: "the resolved range contains no changed files, so the range itself cannot be trusted",
    });
  }
  // Defence in depth for the skip: a file that says it will be reviewed outranks
  // a zero counter, so a miscounted preview can never turn code into a skip.
  if (files.some(file => file.willReview)) {
    return previewResult("review", "review", totals);
  }
  // The skip is the one decision a miscounted payload could turn into "nothing
  // to review", so it is the one place the counters are cross-checked against
  // the file list. Checked after the guards above: a range that already earns a
  // review, or that resolved to no files at all, keeps its existing outcome.
  if (files.length !== totalFiles) {
    return previewScopeFailure(
      `preview.files lists ${files.length} entries but preview.total_files is ${totalFiles}`,
    );
  }
  if (reviewableCount + excludedCount !== totalFiles) {
    return previewScopeFailure(
      `preview.reviewable_count + preview.excluded_count must equal preview.total_files (${reviewableCount} + ${excludedCount} != ${totalFiles})`,
    );
  }
  return previewResult("not_applicable", "not_applicable", totals);
}

/**
 * Step summary for a range that resolved to changed files OCR would not review.
 * The wording has to stay honest: an out-of-scope range is not a clean verdict
 * on code, it is a verdict that there was no code to review.
 */
export function buildNotApplicableSummary({ files = [], totalFiles = 0, reviewableCount = 0, excludedCount = null } = {}) {
  const lines = [
    "## Open Code Review (CI)",
    "",
    "**No code was reviewed: every changed file in the resolved range is outside the review scope.**",
    "",
    `- Changed files in range: ${totalFiles}`,
    `- Reviewable: ${reviewableCount}`,
    `- Out of scope: ${excludedCount ?? files.length}`,
    "",
    "Changed files and why they were skipped:",
    "",
  ];
  for (const file of files) {
    const parts = [];
    if (file.status) parts.push(escapeMarkdownInline(file.status));
    parts.push(file.excludeReason ? `excluded: \`${escapeMarkdownInline(file.excludeReason)}\`` : "excluded");
    lines.push(`- \`${escapeMarkdownInline(file.path ?? "(unknown path)")}\` - ${parts.join(", ")}`);
  }
  lines.push(
    "",
    "No code was reviewed because the range contained no reviewable code. This is **not** a clean verdict on code.",
    "",
    "No report file was written, so the notify handoff publishes nothing for this run.",
  );
  return lines.join("\n");
}

/** One-line `::notice::` body carrying the same meaning as the step summary. */
export function buildNotApplicableNotice({ totalFiles = 0 } = {}) {
  const changed = totalFiles === 1 ? "1 changed file" : `${totalFiles} changed files`;
  return `Open Code Review (CI): no reviewable code in the resolved range (${changed}, all outside the review scope). No code was reviewed, so this is not a clean verdict on code.`;
}

/**
 * Decide what the run means and how it should exit.
 *
 * A skipped or zero-file report is never rendered as a clean review: it is
 * reported as NOT REVIEWED and fails unless OCR_ALLOW_EMPTY_REVIEW is set.
 */
export function summarizeRun(parsed, { mergeGate = false, allowEmptyReview = false } = {}) {
  const heading = [
    "## Open Code Review (CI)",
    "",
    `- Session: \`${parsed.sessionId ?? "unknown"}\``,
    `- Model: \`${parsed.model ?? "unknown"}\``,
    `- Files reviewed: ${parsed.filesReviewed}`,
    `- Comments: ${parsed.comments.length}`,
    `- Critical: ${parsed.bySeverity.critical} | High: ${parsed.bySeverity.high} | Medium: ${parsed.bySeverity.medium} | Low: ${parsed.bySeverity.low}`,
    `- Merge gate: ${mergeGate ? "enabled" : "advisory (notifications only)"}`,
    "",
  ];

  // Partial results are checked before the empty/skipped label so a report with
  // failed file groups can never be accepted through OCR_ALLOW_EMPTY_REVIEW.
  if (parsed.partial) {
    const coverage = parsed.coverage ?? {};
    heading.push(
      "### PARTIAL REVIEW",
      "",
      `Only ${(coverage.completed ?? 0) + (coverage.reused ?? 0)} of ${coverage.selected ?? 0} selected file(s) were reviewed`,
      `(${coverage.failed ?? 0} failed, ${coverage.waived ?? 0} waived).`,
      "",
      "Partial results are **not** a clean result. Re-run the review before trusting this diff.",
    );
    if (parsed.blocking.length) {
      heading.push("", "Findings from the files that were reviewed:", "", ...parsed.blocking.slice(0, 40).map(formatFinding));
    }
    return {
      status: "partial",
      summary: heading.join("\n"),
      annotations: [
        `::error::OCR review incomplete: ${coverage.failed ?? 0} failed group(s) of ${coverage.selected ?? 0} selected file(s).`,
        ...parsed.blocking.slice(0, 20).map(workflowAnnotation),
      ],
      exitCode: 1,
      gateFailed: false,
    };
  }

  if (parsed.notReviewed) {
    const reason = parsed.message
      ? parsed.message.startsWith("Review skipped")
        ? parsed.message
        : `Review skipped: ${parsed.message}`
      : "Review skipped: no files were selected.";
    heading.push(
      "### NOT REVIEWED",
      "",
      reason,
      "",
      "This is **not** a clean result. Nothing was reviewed, so a finding count is meaningless.",
    );
    return {
      status: "not_reviewed",
      summary: heading.join("\n"),
      annotations: [
        `::warning::OCR reviewed 0 files (status: ${escapeCommandData(parsed.status)}${parsed.terminalState ? `, terminal_state: ${escapeCommandData(parsed.terminalState)}` : ""}) - not a clean result.`,
      ],
      exitCode: allowEmptyReview ? 0 : 1,
      gateFailed: false,
    };
  }

  if (parsed.blocking.length) {
    heading.push(
      mergeGate ? "### Merge blocked" : "### Agent handoff",
      "",
      mergeGate
        ? `This run found **${parsed.blocking.length}** critical/high finding(s). Fix them or triage in \`alibaba-findings.md\`, then push again.`
        : `This run found **${parsed.blocking.length}** critical/high finding(s). Webhook/PR handoff runs next; merge is not blocked.`,
      "",
      ...parsed.blocking.slice(0, 40).map(formatFinding),
    );
    if (parsed.blocking.length > 40) {
      heading.push("", `_...and ${parsed.blocking.length - 40} more in the artifact._`);
    }
  } else {
    heading.push("No critical or high findings in the reviewed diff.");
  }
  heading.push("", "Full JSON: workflow artifact `ocr-ci-review-<run_id>`.");

  const annotations = parsed.blocking.slice(0, 20).map(workflowAnnotation);
  const gateFailed = Boolean(mergeGate && parsed.blocking.length);
  if (gateFailed) {
    annotations.push(
      `::error::OCR merge gate failed: ${parsed.bySeverity.critical} critical, ${parsed.bySeverity.high} high.`,
    );
  }
  return {
    status: "reviewed",
    summary: heading.join("\n"),
    annotations,
    exitCode: gateFailed ? 1 : 0,
    gateFailed,
  };
}
