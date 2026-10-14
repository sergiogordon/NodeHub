import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  PREVIEW_DIAGNOSTIC_LIMIT,
  assertReportMatches,
  buildAgentPayload,
  buildDispatchPayload,
  buildNotApplicableNotice,
  buildNotApplicableSummary,
  buildPreviewArgs,
  buildPrComment,
  buildReviewArgs,
  buildRunOutputs,
  escapeMarkdownInline,
  evaluatePreviewScope,
  loadCiReport,
  parseCiReport,
  redactPreviewDiagnostic,
  sanitizeForCommandStream,
  summarizeRun,
  workflowAnnotation,
} from "./ocr-ci-report.mjs";
import {
  configPathFor,
  createIsolatedHome,
  removeIsolatedHome,
  writeOcrCiConfig,
} from "./ocr-ci-config.mjs";
import { CHANNEL_TIMEOUT_MS, postWebhook, repositoryDispatch, runNotify } from "./ocr-ci-notify.mjs";

const HEAD_SHA = "2".repeat(40);
const BASE_SHA = "1".repeat(40);

function items(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({
    item_id: `${prefix}-${index}`,
    path: `${prefix}-${index}.mjs`,
    fingerprint: `fp-${prefix}-${index}`,
  }));
}

function coverageFixture({ selected = 2, completed = 2, reused = 0, failed = 0, waived = 0 } = {}) {
  const selectedItems = items("selected", selected);
  return {
    selected: selectedItems,
    completed: selectedItems.slice(0, completed),
    reused: items("reused", reused),
    failed: items("failed", failed),
    waived: items("waived", waived),
  };
}

function reportFixture({
  comments = [],
  filesReviewed = 2,
  coverage = coverageFixture(),
  terminalState = "complete",
  status = "complete",
  manifest = true,
  input = { mode: "range", resolved_base: BASE_SHA, resolved_head: HEAD_SHA, exact_range: `${BASE_SHA}..${HEAD_SHA}` },
} = {}) {
  const report = {
    status,
    session_id: "test-session",
    llm: { provider: "opencode-go", model: "deepseek-flash" },
    summary: { files_reviewed: filesReviewed, comments: comments.length },
    comments,
    tool_calls: { total: 0, by_tool: {}, failure: 0, failure_by_tool: {}, failure_details: [] },
  };
  if (manifest) report.manifest = { schema_version: "ocr.run-manifest/v1", terminal_state: terminalState, input, coverage };
  return report;
}

function tempPaths(context) {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-test-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    reportPath: join(dir, "ci-review.json"),
    payloadPath: join(dir, "ci-agent-payload.json"),
    commentPath: join(dir, "ci-agent-pr-comment.md"),
  };
}

/**
 * The notify lane always binds the artifact to an expected head revision, so
 * tests inject the shared HEAD_SHA unless they deliberately override it.
 */
function notifyWithDefaults(options = {}) {
  return runNotify({
    ...options,
    env: {
      OCR_EXPECTED_HEAD_SHA: HEAD_SHA,
      // runNotify writes outputs and the summary to the real Actions files
      // whenever those variables are set, so keep the in-process tests off
      // them and on their injected log/return values instead.
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
      ...(options.env ?? {}),
    },
  });
}

function highFinding(overrides = {}) {
  return {
    path: "server/provider-http.mjs",
    content: "Missing allowlist check",
    start_line: 12,
    end_line: 14,
    category: "security",
    severity: "high",
    ...overrides,
  };
}

test("parses a complete report and splits severities", () => {
  const parsed = parseCiReport(
    reportFixture({
      comments: [highFinding(), highFinding({ severity: "low", path: "src/lib/x.ts" })],
    }),
  );
  assert.equal(parsed.notReviewed, false);
  assert.equal(parsed.partial, false);
  assert.equal(parsed.bySeverity.high, 1);
  assert.equal(parsed.bySeverity.low, 1);
  assert.equal(parsed.blocking.length, 1);
  assert.equal(parsed.filesReviewed, 2);
});

test("accepts CLI file-level findings with start_line 0 and normalizes the line", () => {
  const parsed = parseCiReport(
    reportFixture({ comments: [highFinding({ start_line: 0, end_line: 0 })] }),
  );
  assert.equal(parsed.comments[0].start_line, null);
  assert.match(workflowAnnotation(parsed.comments[0]), /line=1/);
  assert.match(summarizeRun(parsed, {}).summary, /server\/provider-http\.mjs:1/);
});

test("rejects unknown severities instead of treating them as non-blocking", () => {
  assert.throws(
    () => parseCiReport(reportFixture({ comments: [highFinding({ severity: "moderate" })] })),
    /severity "moderate" is not one of/,
  );
});

test("rejects unknown or failed statuses", () => {
  assert.throws(() => parseCiReport(reportFixture({ status: "failed" })), /is unknown/);
  assert.throws(() => parseCiReport(reportFixture({ status: "error" })), /is unknown/);
});

test("requires manifest coverage for a completed review", () => {
  assert.throws(
    () => parseCiReport(reportFixture({ coverage: {} })),
    /coverage\.selected must be an array/,
  );
  assert.throws(
    () => parseCiReport(reportFixture({ manifest: false })),
    /coverage is missing/,
  );
});

test("rejects coverage that is missing selected items by identity", () => {
  const parsed = parseCiReport(reportFixture({ coverage: coverageFixture({ selected: 3, completed: 2 }) }));
  assert.equal(parsed.partial, true);
  assert.equal(parsed.coverage.missing, 1);
});

test("rejects duplicate file coverage across completed and reused buckets", () => {
  const shared = items("selected", 1)[0];
  assert.throws(
    () => parseCiReport(reportFixture({
      coverage: {
        selected: [shared],
        completed: [shared],
        reused: [shared],
        failed: [],
        waived: [],
      },
    })),
    /more than one of completed, reused, and waived/,
  );
});

test("treats a fully reused OCR cache hit as reviewed even when files_reviewed is zero", () => {
  const selectedItems = items("selected", 2);
  const parsed = parseCiReport(reportFixture({
    filesReviewed: 0,
    coverage: {
      selected: selectedItems,
      completed: [],
      reused: selectedItems,
      failed: [],
      waived: [],
    },
  }));
  assert.equal(parsed.notReviewed, false);
  assert.equal(parsed.partial, false);
  const result = summarizeRun(parsed, {});
  assert.equal(result.exitCode, 0);
  assert.match(result.summary, /No critical or high findings/);
});

test("rejects coverage with failed groups even when counts look complete", () => {
  const parsed = parseCiReport(reportFixture({ coverage: coverageFixture({ failed: 1 }) }));
  assert.equal(parsed.partial, true);
  assert.equal(parsed.coverage.failed, 1);
});

test("rejects partial or failed terminal states even when counts look complete", () => {
  assert.equal(parseCiReport(reportFixture({ terminalState: "partial" })).partial, true);
  assert.equal(parseCiReport(reportFixture({ terminalState: "failed" })).partial, true);
  assert.throws(() => parseCiReport(reportFixture({ terminalState: "mystery" })), /not a recognised review outcome/);
});

test("treats skipped and zero-file reports as not reviewed, not clean", () => {
  const skipped = parseCiReport(
    reportFixture({ status: "skipped", filesReviewed: 0, coverage: coverageFixture({ selected: 0, completed: 0 }) }),
  );
  assert.equal(skipped.notReviewed, true);
  const summarized = summarizeRun(skipped, {});
  assert.equal(summarized.status, "not_reviewed");
  assert.equal(summarized.exitCode, 1);
  assert.match(summarized.summary, /NOT REVIEWED/);
  assert.doesNotMatch(summarized.summary, /No critical or high findings/);
  assert.equal(summarizeRun(skipped, { allowEmptyReview: true }).exitCode, 0);
});

test("summarizes reviewed runs with and without the merge gate", () => {
  const clean = parseCiReport(reportFixture());
  assert.equal(summarizeRun(clean, {}).exitCode, 0);
  assert.match(summarizeRun(clean, {}).summary, /No critical or high findings in the reviewed diff/);

  const blocking = parseCiReport(reportFixture({ comments: [highFinding()] }));
  const advisory = summarizeRun(blocking, { mergeGate: false });
  assert.equal(advisory.exitCode, 0);
  assert.match(advisory.summary, /Agent handoff/);

  const gated = summarizeRun(blocking, { mergeGate: true });
  assert.equal(gated.exitCode, 1);
  assert.match(gated.summary, /Merge blocked/);
});

test("summarizes partial reviews as failures with coverage numbers", () => {
  const parsed = parseCiReport(reportFixture({ coverage: coverageFixture({ selected: 3, completed: 2, failed: 1 }) }));
  const result = summarizeRun(parsed, {});
  assert.equal(result.status, "partial");
  assert.equal(result.exitCode, 1);
  assert.match(result.summary, /PARTIAL REVIEW/);
});

test("a skipped label never bypasses partial coverage validation", () => {
  const parsed = parseCiReport(
    reportFixture({
      status: "skipped",
      filesReviewed: 0,
      terminalState: "skipped",
      coverage: coverageFixture({ selected: 2, completed: 1, failed: 1 }),
    }),
  );
  assert.equal(parsed.notReviewed, true);
  assert.equal(parsed.partial, true);
  const result = summarizeRun(parsed, { allowEmptyReview: true });
  assert.equal(result.status, "partial");
  assert.equal(result.exitCode, 1, "empty-review override must not accept failed groups");
});

test("not-reviewed annotations escape report-supplied status and terminal state", () => {
  // Unknown terminal states are rejected outright by the parser...
  assert.throws(
    () => parseCiReport(reportFixture({ status: "skipped", filesReviewed: 0, terminalState: "skipped\n::error::injected" })),
    /not a recognised review outcome/,
  );

  // ...and if a value ever reaches summarizeRun, it is escaped, not executed.
  const forged = {
    ...parseCiReport(reportFixture({ status: "skipped", filesReviewed: 0, coverage: coverageFixture({ selected: 0, completed: 0 }) })),
    status: "skipped\n::error::injected",
    terminalState: "skipped\n::error::injected",
  };
  const result = summarizeRun(forged, {});
  assert.equal(result.exitCode, 1);
  for (const annotation of result.annotations) {
    assert.equal(annotation.split("\n").length, 1);
  }
  assert.match(result.annotations[0], /status: skipped%0A::error::injected/);
  assert.match(result.annotations[0], /terminal_state: skipped%0A::error::injected/);
});

test("webhook fires for partial and not-reviewed handoffs, not only for findings", async (context) => {
  const partialPaths = tempPaths(context);
  writeFileSync(
    partialPaths.reportPath,
    JSON.stringify(reportFixture({ coverage: coverageFixture({ selected: 2, completed: 1, failed: 1 }) })),
  );
  const partialCalls = [];
  const partial = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook" },
    paths: partialPaths,
    fetchImpl: async (url, init) => {
      partialCalls.push({ url, init });
      return { ok: true, status: 204, text: async () => "" };
    },
    log: () => {},
  });
  assert.equal(partial.outputs.status, "partial");
  assert.equal(partial.outputs.has_findings, "false");
  assert.equal(partial.outputs.webhook_sent, "true");
  assert.equal(partialCalls.length, 1);

  const emptyPaths = tempPaths(context);
  writeFileSync(
    emptyPaths.reportPath,
    JSON.stringify(
      reportFixture({
        status: "skipped",
        filesReviewed: 0,
        terminalState: "skipped",
        coverage: coverageFixture({ selected: 0, completed: 0 }),
      }),
    ),
  );
  const emptyCalls = [];
  const empty = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook" },
    paths: emptyPaths,
    fetchImpl: async (url, init) => {
      emptyCalls.push({ url, init });
      return { ok: true, status: 204, text: async () => "" };
    },
    log: () => {},
  });
  assert.equal(empty.outputs.status, "not_reviewed");
  assert.equal(empty.outputs.webhook_sent, "true");
  assert.equal(emptyCalls.length, 1);
});

test("notify publishes a skipped report with failed groups as partial, not as an empty review", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(
    paths.reportPath,
    JSON.stringify(
      reportFixture({
        status: "skipped",
        filesReviewed: 0,
        terminalState: "skipped",
        coverage: coverageFixture({ selected: 2, completed: 1, failed: 1 }),
      }),
    ),
  );
  let fetchCalls = 0;
  const result = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9" },
    paths,
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(result.outputs.status, "partial");
  assert.equal(result.outputs.partial, "true");
  assert.equal(result.outputs.has_findings, "false");
  assert.equal(fetchCalls, 0);

  const payload = JSON.parse(readFileSync(paths.payloadPath, "utf8"));
  assert.equal(payload.event, "ocr.partial_review");
  assert.equal(payload.review.status, "partial");
  assert.equal(payload.review.partial, true);
  assert.match(readFileSync(paths.commentPath, "utf8"), /OCR review was partial/);
});

test("escapes workflow command data and properties", () => {
  const annotation = workflowAnnotation({
    severity: "high",
    path: "server/a,b:c\n.mjs",
    content: "50% broken\nsecond line",
    start_line: 3,
  });
  assert.match(annotation, /file=server\/a%2Cb%3Ac%0A\.mjs/);
  assert.match(annotation, /line=3/);
  // Only the first content line becomes the annotation message, and % is escaped.
  assert.match(annotation, /::50%25 broken$/);
  assert.equal(annotation.split("\n").length, 1);

  // CR in a property is escaped, and CR in content is stripped before the
  // annotation is assembled, so no control characters reach the log stream.
  const carriageReturn = workflowAnnotation({
    severity: "high",
    path: "server/a\rb.mjs",
    content: "first\r\n::error::injected",
    start_line: 2,
  });
  assert.match(carriageReturn, /file=server\/a%0Db\.mjs/);
  assert.match(carriageReturn, /::first$/);
  assert.ok(!carriageReturn.includes("\r"), "no raw CR");
  assert.equal(carriageReturn.split("\n").length, 1);
});

test("escapeMarkdownInline flattens a filename that contains line breaks", () => {
  const flattened = escapeMarkdownInline("evil\n## Injected");
  assert.equal(flattened, "evil ## Injected");
  assert.ok(!flattened.includes("\n"), "a newline must not survive into an inline code span");

  // CRLF and runs of spaces or tabs flatten the same way; single spaces stay.
  assert.equal(escapeMarkdownInline("a\r\nb\t\tc  d"), "a b c d");
  // Existing entity behaviour is unchanged.
  assert.equal(escapeMarkdownInline("a`b<c>d&e"), "a'b&lt;c&gt;d&amp;e");

  // The rendered summary is the real sink: a path from the preview JSON cannot
  // end its code span and open a heading on the next line.
  const summary = buildNotApplicableSummary({
    files: [{ path: "evil\n## Injected", status: "modified", excludeReason: "unsupported_ext", willReview: false }],
    totalFiles: 1,
    reviewableCount: 0,
    excludedCount: 1,
  });
  assert.match(summary, /`evil ## Injected` - modified, excluded: `unsupported_ext`/);
  assert.ok(
    summary.split("\n").every(line => !/^\s*#+\s*Injected/.test(line)),
    "an injected path must never render as a heading",
  );
});

test("escapeMarkdownInline folds Unicode line and paragraph separators", () => {
  // Git permits any byte but NUL and `/` in a filename, so a lone U+2028 or
  // U+2029 (and NEL, vertical tab, form feed) can arrive where only `\r`/`\n`
  // were expected and start a new Markdown line inside the code span.
  const separators = ["\u2028", "\u2029", "\u0085", "\u000b", "\u000c"];
  for (const separator of separators) {
    const flattened = escapeMarkdownInline(`evil${separator}## Injected`);
    assert.equal(flattened, "evil ## Injected", JSON.stringify(separator));
    assert.ok(!flattened.includes(separator), `${JSON.stringify(separator)} must not survive`);
  }

  // Ordinary values are untouched: no separator means no change, including
  // non-ASCII text that is not a terminator.
  assert.equal(escapeMarkdownInline("plain path/to/file.mjs"), "plain path/to/file.mjs");
  assert.equal(escapeMarkdownInline("caf\u00e9\u2014menu.md"), "caf\u00e9\u2014menu.md");

  // The rendered summary is the real sink: a Unicode separator in a preview
  // path cannot end its code span and open a heading on the next line.
  const summary = buildNotApplicableSummary({
    files: [{ path: "evil\u2028## Injected", status: "modified", excludeReason: "unsupported_ext", willReview: false }],
    totalFiles: 1,
    reviewableCount: 0,
    excludedCount: 1,
  });
  assert.match(summary, /`evil ## Injected` - modified, excluded: `unsupported_ext`/);
  assert.ok(
    summary.split(/\r\n|[\n\r\v\f\u2028\u2029\u0085]/).every(line => !/^\s*#+\s*Injected/.test(line)),
    "an injected Unicode separator must never render as a heading",
  );
  for (const separator of separators) {
    assert.ok(!summary.includes(separator), `the summary must not carry ${JSON.stringify(separator)}`);
  }
});

test("redactPreviewDiagnostic removes the key, masks sk- tokens, and stays bounded", () => {
  const realKey = "sk-live-not-a-real-key-000111";
  const embedded = redactPreviewDiagnostic(`failed with ${realKey} in it`, realKey);
  assert.equal(embedded, "failed with [REDACTED] in it");
  assert.ok(!embedded.includes(realKey));

  // A key the caller does not hold is still masked by shape.
  assert.equal(redactPreviewDiagnostic("token sk-abcdefghijklmnop rejected", ""), "token [REDACTED] rejected");

  // CR/LF and whitespace runs collapse to single spaces, and the text is trimmed.
  assert.equal(redactPreviewDiagnostic("line one\r\nline two\n\n\tline three  ", realKey), "line one line two line three");

  const short = redactPreviewDiagnostic("short text", realKey);
  assert.equal(short, "short text");
  assert.ok(!short.includes("[...]"), "no elision marker when nothing was dropped");

  const long = redactPreviewDiagnostic("x".repeat(5000), realKey);
  assert.ok(long.length <= PREVIEW_DIAGNOSTIC_LIMIT, `bounded excerpt, got ${long.length} characters`);
  assert.ok(long.endsWith(" [...]"), "truncation must be visible");

  // A long stderr body carrying the key must not hand the key back. The secret
  // here is opaque, so this exercises the literal-key pass rather than /\bsk-/.
  const opaqueSecret = "zzz-4f2a9c-token-77";
  const tail = redactPreviewDiagnostic(`${"y".repeat(4000)} ${opaqueSecret}`, opaqueSecret);
  assert.ok(!tail.includes(opaqueSecret), "a truncated excerpt must not leak the key");
  assert.ok(tail.length <= PREVIEW_DIAGNOSTIC_LIMIT);

  // Non-string input is coerced with String(...), never thrown on.
  assert.equal(redactPreviewDiagnostic(undefined, realKey), "");
  assert.equal(redactPreviewDiagnostic(null, undefined), "");
  assert.equal(redactPreviewDiagnostic(42, realKey), "42");
});

test("guards stale reports by manifest head SHA", () => {
  const parsed = parseCiReport(reportFixture());
  assertReportMatches(parsed, { expectedHeadSha: HEAD_SHA });
  assert.throws(() => assertReportMatches(parsed, { expectedHeadSha: "3".repeat(40) }), /stale or mismatched report/);
  assert.throws(() => assertReportMatches(parseCiReport(reportFixture({ input: null })), { expectedHeadSha: HEAD_SHA }), /manifest.input is missing/);
});

test("builds agent payloads with dispatch-safe top-level keys", () => {
  const parsed = parseCiReport(reportFixture({ comments: [highFinding()] }));
  const github = { repository: "o/r", run_id: "7", run_url: "https://github.com/o/r/actions/runs/7" };
  const payload = buildAgentPayload({
    report: parsed.report,
    blocking: parsed.blocking,
    bySeverity: parsed.bySeverity,
    github,
    review: { status: "reviewed", files_reviewed: parsed.filesReviewed, terminal_state: parsed.terminalState, coverage: parsed.coverage },
  });
  assert.equal(payload.event, "ocr.findings.critical_high");
  assert.equal(payload.findings.length, 1);
  assert.ok(Object.keys(payload).length <= 10);
  assert.match(buildPrComment(payload), /OCR agent handoff/);

  const clear = buildAgentPayload({
    report: parsed.report,
    blocking: [],
    bySeverity: parsed.bySeverity,
    github,
    review: { status: "reviewed", files_reviewed: 2 },
  });
  assert.equal(clear.event, "ocr.findings.clear");
  assert.equal(buildPrComment(clear), null);

  const notReviewed = buildAgentPayload({
    report: parsed.report,
    blocking: [],
    bySeverity: parsed.bySeverity,
    github,
    review: { status: "not_reviewed", files_reviewed: 0 },
  });
  assert.equal(notReviewed.event, "ocr.not_reviewed");
  assert.match(buildPrComment(notReviewed), /did not run/);
});

test("dispatch payload trimming uses UTF-8 bytes, not string length", () => {
  const longFinding = highFinding({ content: "\u4e2d\u6587\u5185\u5bb9".repeat(300) });
  const payload = {
    version: 1,
    event: "ocr.findings.critical_high",
    github: { repository: "o/r" },
    review: { status: "reviewed" },
    ocr: { session_id: "s" },
    summary: { critical: 0, high: 3, medium: 0, low: 0 },
    findings: [longFinding, { ...longFinding, path: "b.mjs" }, { ...longFinding, path: "c.mjs" }],
    agent_instructions: ["fix"],
  };
  const compact = buildDispatchPayload(payload, { maxBytes: 1200, maxContent: 900 });
  assert.ok(Buffer.byteLength(JSON.stringify(compact), "utf8") <= 1200);
  assert.ok(compact.findings.length < payload.findings.length);
  assert.ok(Object.keys(compact).length <= 10);
});

test("builds review args for commit and range modes", () => {
  const commitArgs = buildReviewArgs({ commit: "abc123", model: "deepseek-flash", exclude: "a,**/*.css" });
  assert.deepEqual(commitArgs.slice(-2), ["--commit", "abc123"]);
  const rangeArgs = buildReviewArgs({ from: BASE_SHA, to: HEAD_SHA, model: "deepseek-flash" });
  assert.deepEqual(rangeArgs.slice(-4), ["--from", BASE_SHA, "--to", HEAD_SHA]);
  assert.throws(() => buildReviewArgs({ model: "deepseek-flash" }), /Set OCR_COMMIT or both OCR_FROM and OCR_TO/);
});

/** Every `--flag value` pair in an argv list. Only `--preview` is value-less. */
function argPairs(args) {
  const pairs = [];
  for (let index = 0; index < args.length; index += 1) {
    if (!args[index].startsWith("--")) continue;
    pairs.push([args[index], args[index + 1] ?? null]);
    index += 1;
  }
  return pairs;
}

test("builds preview args that mirror the review range and drop the report", () => {
  const options = { from: BASE_SHA, to: HEAD_SHA, model: "deepseek-flash", exclude: "package-lock.json,**/*.png" };
  const reportPath = ".opencodereview/reports/ci-review.json";
  const review = buildReviewArgs({ ...options, reportPath });
  const preview = buildPreviewArgs(options);

  assert.ok(preview.includes("--preview"), "the scope check must be a preview");
  assert.equal(preview[preview.length - 1], "--preview");
  assert.ok(!preview.includes("--output"), "a preview writes no report");
  assert.ok(!review.includes("--preview"), "the review itself is not a preview");

  // Every flag the preview carries must carry the same value in the review, so
  // the two invocations cannot describe different ranges or rule sets.
  const reviewPairs = new Map(argPairs(review));
  for (const [flag, value] of argPairs(preview)) {
    if (flag === "--preview") continue;
    assert.equal(reviewPairs.get(flag), value, `preview and review must agree on ${flag}`);
    assert.notEqual(value, null, `${flag} must carry a value`);
  }
  assert.equal(reviewPairs.get("--output"), reportPath);
  assert.equal(reviewPairs.get("--rule"), ".opencodereview/rule.json");
  assert.equal(reviewPairs.get("--background-file"), ".opencodereview/background.md");
  assert.equal(reviewPairs.get("--concurrency"), "4");
  assert.equal(reviewPairs.get("--provider"), "opencode-go");
  assert.equal(reviewPairs.get("--model"), "deepseek-flash");
  assert.equal(reviewPairs.get("--exclude"), "package-lock.json,**/*.png");
  assert.equal(reviewPairs.get("--from"), BASE_SHA);
  assert.equal(reviewPairs.get("--to"), HEAD_SHA);

  // Commit xor range is carried exactly the way the review carries it.
  const commitPreview = buildPreviewArgs({ commit: "abc123", model: "deepseek-flash" });
  assert.deepEqual(commitPreview.slice(-3), ["--commit", "abc123", "--preview"]);
  assert.throws(() => buildPreviewArgs({ model: "deepseek-flash" }), /Set OCR_COMMIT or both OCR_FROM and OCR_TO/);
  assert.throws(() => buildPreviewArgs({ from: BASE_SHA, to: HEAD_SHA }), /require a model id/);
});

test("preview scope decides review, not-applicable, and fail from the resolved range", () => {
  const reviewable = evaluatePreviewScope({
    files: [
      { path: "scripts/a.mjs", status: "modified", will_review: true },
      { path: "docs/x.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
    ],
    total_files: 2,
    reviewable_count: 1,
    excluded_count: 1,
  });
  assert.equal(reviewable.outcome, "review");
  assert.equal(reviewable.reviewableCount, 1);

  const docsOnly = evaluatePreviewScope({
    files: [
      { path: "docs/cloudflare-migration.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
    ],
    total_files: 1,
    total_insertions: 45,
    total_deletions: 21,
    reviewable_count: 0,
    excluded_count: 1,
  });
  assert.equal(docsOnly.outcome, "not_applicable");
  assert.equal(docsOnly.files.length, 1);
  assert.equal(docsOnly.files[0].excludeReason, "unsupported_ext");
  assert.equal(docsOnly.totalFiles, 1);

  // A range that resolved to nothing is suspect, never "nothing to review".
  const emptyRange = evaluatePreviewScope({ files: [], total_files: 0, reviewable_count: 0, excluded_count: 0 });
  assert.equal(emptyRange.outcome, "fail");
  assert.equal(emptyRange.code, "empty_range");

  const malformed = [
    ["null", null],
    ["array payload", []],
    ["string payload", "files: []"],
    ["number payload", 7],
    ["missing files", { total_files: 1, reviewable_count: 0, excluded_count: 0 }],
    ["files not an array", { files: {}, total_files: 1, reviewable_count: 0, excluded_count: 0 }],
    ["missing total_files", { files: [], reviewable_count: 0, excluded_count: 0 }],
    ["missing reviewable_count", { files: [], total_files: 1, excluded_count: 0 }],
    ["missing excluded_count", { files: [], total_files: 1, reviewable_count: 0 }],
    ["string count", { files: [], total_files: "1", reviewable_count: 0, excluded_count: 0 }],
    ["fractional count", { files: [], total_files: 1.5, reviewable_count: 0, excluded_count: 0 }],
    ["negative count", { files: [], total_files: 1, reviewable_count: -1, excluded_count: 0 }],
    ["NaN count", { files: [], total_files: Number.NaN, reviewable_count: 0, excluded_count: 0 }],
    ["null file entry", { files: [null], total_files: 1, reviewable_count: 0, excluded_count: 0 }],
  ];
  for (const [label, payload] of malformed) {
    const scope = evaluatePreviewScope(payload);
    assert.equal(scope.outcome, "fail", label);
    assert.equal(scope.code, "invalid_preview", label);
    assert.ok(scope.reason, `${label}: a failure must explain itself`);
  }
});

test("a preview claiming reviewable files is never read as not-applicable", () => {
  // Negative control: whatever the counters say, a file that will be reviewed
  // keeps the range in scope, so no miscount can skip a review that has code.
  const lyingCounts = evaluatePreviewScope({
    files: [{ path: "scripts/a.mjs", status: "modified", will_review: true }],
    total_files: 1,
    reviewable_count: 0,
    excluded_count: 0,
  });
  assert.equal(lyingCounts.outcome, "review");
  assert.notEqual(lyingCounts.outcome, "not_applicable");

  const mixed = evaluatePreviewScope({
    files: [
      { path: "docs/x.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
      { path: "scripts/b.mjs", status: "added", will_review: true },
    ],
    total_files: 2,
    reviewable_count: 0,
    excluded_count: 2,
  });
  assert.equal(mixed.outcome, "review");
});

test("preview scope fails closed when the counters disagree with the file list", () => {
  // files.length < total_files: the file list is truncated relative to the count.
  const truncated = evaluatePreviewScope({
    files: [{ path: "docs/x.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" }],
    total_files: 2,
    reviewable_count: 0,
    excluded_count: 2,
  });
  assert.equal(truncated.outcome, "fail");
  assert.equal(truncated.code, "invalid_preview");
  assert.match(truncated.reason, /preview\.files lists 1 entries but preview\.total_files is 2/);

  // Counters that do not add up to total_files.
  const miscounted = evaluatePreviewScope({
    files: [
      { path: "docs/x.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
      { path: "docs/y.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
    ],
    total_files: 2,
    reviewable_count: 0,
    excluded_count: 0,
  });
  assert.equal(miscounted.outcome, "fail");
  assert.equal(miscounted.code, "invalid_preview");
  assert.match(miscounted.reason, /must equal preview\.total_files/);

  // Negative control: counters that add up and still carry a will_review file
  // reach the review, so the cross-check can never turn code into a skip.
  const consistentWithCode = evaluatePreviewScope({
    files: [{ path: "scripts/a.mjs", status: "added", will_review: true }],
    total_files: 1,
    reviewable_count: 0,
    excluded_count: 1,
  });
  assert.equal(consistentWithCode.outcome, "review");
  assert.notEqual(consistentWithCode.outcome, "not_applicable");
});

test("the out-of-scope summary names every excluded path and refuses to read as clean", () => {
  const scope = evaluatePreviewScope({
    files: [
      { path: "docs/cloudflare-migration.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" },
      { path: "design/logo.png", status: "modified", will_review: false, exclude_reason: "excluded_path" },
    ],
    total_files: 2,
    reviewable_count: 0,
    excluded_count: 2,
  });
  assert.equal(scope.outcome, "not_applicable");

  const summary = buildNotApplicableSummary(scope);
  assert.match(summary, /^## Open Code Review \(CI\)/);
  assert.match(summary, /every changed file in the resolved range is outside the review scope/);
  assert.match(summary, /`docs\/cloudflare-migration\.md` - modified, excluded: `unsupported_ext`/);
  assert.match(summary, /`design\/logo\.png` - modified, excluded: `excluded_path`/);
  assert.match(summary, /is \*\*not\*\* a clean verdict on code/);
  assert.doesNotMatch(summary, /No critical or high findings/);

  const notice = buildNotApplicableNotice(scope);
  assert.equal(notice.split("\n").length, 1);
  assert.match(notice, /no reviewable code in the resolved range \(2 changed files/);
  assert.match(notice, /not a clean verdict on code/);

  // Paths and reasons come from the CLI, so they cannot break out of the span.
  const hostile = buildNotApplicableSummary(
    evaluatePreviewScope({
      files: [{ path: "docs/`a`</b>.md", status: "modified", will_review: false, exclude_reason: "unsupported_ext" }],
      total_files: 1,
      reviewable_count: 0,
      excluded_count: 1,
    }),
  );
  assert.match(hostile, /docs\/'a'&lt;\/b&gt;\.md/);
  assert.ok(!hostile.includes("<"), "raw HTML must not survive into the rendered summary");
});

test("isolated OCR config stays out of the operator HOME with 0600 permissions", (context) => {
  const home = createIsolatedHome();
  context.after(() => removeIsolatedHome(home));
  const configPath = writeOcrCiConfig("test-key-not-real", home);
  assert.equal(configPath, configPathFor(home));
  assert.ok(configPath.startsWith(home));
  assert.notEqual(configPath, join(homedir(), ".opencodereview", "config.json"));
  if (process.platform !== "win32") assert.equal(statSync(configPath).mode & 0o777, 0o600);
  // The provider is the OpenCode Go gate reached as a custom, OpenAI-compatible
  // provider, and every request has to name a session or the gate refuses it.
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(config.provider, "opencode-go");
  assert.equal(config.custom_providers["opencode-go"].url, "https://opencode.ai/zen/go/v1");
  assert.equal(config.custom_providers["opencode-go"].protocol, "openai");
  assert.equal(config.custom_providers["opencode-go"].model, "deepseek-flash");
  assert.ok(config.custom_providers["opencode-go"].extra_headers["x-opencode-session"]);
  assert.deepEqual(config.custom_providers["opencode-go"].extra_body, { thinking: { type: "disabled" } });
  assert.equal(config.providers, undefined, "the run config must not carry a second provider");
  assert.throws(() => writeOcrCiConfig("key"), /isolated HOME/);
  assert.throws(() => writeOcrCiConfig(""), /OPENCODE_GO_API_KEY is required/);
});

test("two runs never share a routing session", (context) => {
  const first = createIsolatedHome();
  const second = createIsolatedHome();
  context.after(() => removeIsolatedHome(first));
  context.after(() => removeIsolatedHome(second));
  const read = home => JSON.parse(readFileSync(writeOcrCiConfig("test-key-not-real", home), "utf8"));
  const a = read(first).custom_providers["opencode-go"].extra_headers["x-opencode-session"];
  const b = read(second).custom_providers["opencode-go"].extra_headers["x-opencode-session"];
  assert.notEqual(a, b);
});

test("a pre-CLI setup failure still removes the run-scoped key directory", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  // A file where the reports directory belongs makes mkdirSync fail after the
  // API key has already been written into the isolated HOME.
  mkdirSync(join(dir, ".opencodereview"), { recursive: true });
  writeFileSync(join(dir, ".opencodereview", "reports"), "not a directory");

  const homesBefore = new Set(readdirSync(tmpdir()).filter(name => name.startsWith("ocr-ci-home-")));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./ocr-ci-review.mjs", import.meta.url))], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      OPENCODE_GO_API_KEY: "sk-test-not-real",
      OCR_COMMIT: "HEAD",
      OCR_FROM: "",
      OCR_TO: "",
      OCR_EXPECTED_HEAD: "",
      // The runner writes outputs to GITHUB_OUTPUT/GITHUB_STEP_SUMMARY when
      // those are set, which would replace the stdout lines this test asserts.
      // Blank them so the child always takes the stdout path, even in Actions.
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
    },
  });
  const leaked = readdirSync(tmpdir())
    .filter(name => name.startsWith("ocr-ci-home-"))
    .filter(name => !homesBefore.has(name));

  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(`${result.stdout}${result.stderr}`, /before the CLI could run/);
  assert.match(result.stdout, /gate=failed/);
  assert.deepEqual(leaked, [], `run-scoped HOME leaked: ${leaked.join(", ")}`);
});

test("notify refuses to load or publish without a valid expected head", async (context) => {
  const cases = [
    ["missing", undefined],
    ["empty", ""],
    ["whitespace", "   "],
    ["short", "abc123"],
    ["not-hex", "z".repeat(40)],
    ["wrong-length", "a".repeat(39)],
  ];
  for (const [label, value] of cases) {
    const paths = tempPaths(context);
    writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
    let fetchCalls = 0;
    const env = {
      GITHUB_REPOSITORY: "o/r",
      OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook",
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
    };
    if (value !== undefined) env.OCR_EXPECTED_HEAD_SHA = value;

    const result = await runNotify({
      env,
      paths,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("outbound call attempted without a bound revision");
      },
      log: () => {},
    });

    assert.equal(result.outputs.status, "invalid_expected_head", label);
    assert.equal(result.outputs.pr_comment_path, "", label);
    assert.equal(result.outputs.has_findings, "false", label);
    assert.equal(fetchCalls, 0, `${label}: no network`);
    assert.ok(!existsSync(paths.payloadPath), `${label}: no payload write`);
    assert.ok(!existsSync(paths.commentPath), `${label}: no comment write`);
  }
});

test("a CLI error is surfaced as status=error even when the run already fails", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-cli-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const expected = "a".repeat(40);
  // A partial report already exits 1 on its own; the CLI error must still win.
  const report = {
    status: "complete",
    session_id: "stub-session",
    llm: { model: "deepseek-flash" },
    summary: { files_reviewed: 2, comments: [] },
    comments: [],
    manifest: {
      terminal_state: "complete",
      input: { mode: "range", resolved_head: expected },
      coverage: {
        selected: [
          { item_id: "1", path: "a.mjs" },
          { item_id: "2", path: "b.mjs" },
        ],
        completed: [{ item_id: "1", path: "a.mjs" }],
        reused: [],
        failed: [{ item_id: "2", path: "b.mjs" }],
        waived: [],
      },
    },
  };
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  const previewPayload = JSON.stringify({
    files: [{ path: "a.mjs", status: "modified", will_review: true }],
    total_files: 1,
    reviewable_count: 1,
    excluded_count: 0,
  });
  writeFileSync(
    join(dir, "node_modules", ".bin", "ocr"),
    `#!/bin/bash\nif [[ " $* " == *" --preview "* ]]; then printf '%s' '${previewPayload}'; exit 0; fi\nmkdir -p .opencodereview/reports\nprintf '%s' '${JSON.stringify(report)}' > .opencodereview/reports/ci-review.json\nexit 1\n`,
    { mode: 0o755 },
  );

  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./ocr-ci-review.mjs", import.meta.url))], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      OPENCODE_GO_API_KEY: "sk-test-not-real",
      OCR_COMMIT: expected,
      OCR_FROM: "",
      OCR_TO: "",
      OCR_EXPECTED_HEAD: expected,
      // Blanking these keeps assertions on stdout deterministic under Actions,
      // where the real step env points them at per-step files.
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
    },
  });
  const stdout = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 1, stdout);
  assert.match(result.stdout, /output status=error/, stdout);
  assert.match(result.stdout, /output gate=failed/, stdout);
  assert.match(stdout, /CLI ERROR/);
  assert.match(stdout, /OCR review incomplete|PARTIAL REVIEW/);
  assert.notEqual(result.stdout.match(/output status=(\w+)/)?.[1], "partial");
});

/**
 * A stand-in OCR CLI: it answers `--preview` with the given payload and leaves
 * a marker behind if the real review is ever invoked.
 */
function writePreviewStub(dir, previewText) {
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  const script = [
    "#!/bin/bash",
    `if [[ " $* " == *" --preview "* ]]; then printf '%s' '${previewText}'; exit 0; fi`,
    "touch review-ran",
    "exit 0",
  ].join("\n");
  writeFileSync(join(dir, "node_modules", ".bin", "ocr"), `${script}\n`, { mode: 0o755 });
}

function runReviewer(dir, env = {}) {
  return spawnSync(process.execPath, [fileURLToPath(new URL("./ocr-ci-review.mjs", import.meta.url))], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      OPENCODE_GO_API_KEY: "sk-test-not-real",
      OCR_COMMIT: "",
      OCR_FROM: BASE_SHA,
      OCR_TO: HEAD_SHA,
      OCR_EXPECTED_HEAD: HEAD_SHA,
      // Blanking these keeps assertions on stdout deterministic under Actions,
      // where the real step env points them at per-step files.
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
      ...env,
    },
  });
}

test("a range whose only changes are out of scope exits 0 with a notice and no report", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-scope-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  writePreviewStub(
    dir,
    JSON.stringify({
      files: [
        {
          path: "docs/cloudflare-migration.md",
          status: "modified",
          insertions: 45,
          deletions: 21,
          will_review: false,
          exclude_reason: "unsupported_ext",
        },
      ],
      total_insertions: 45,
      total_deletions: 21,
      total_files: 1,
      reviewable_count: 0,
      excluded_count: 1,
    }),
  );

  const result = runReviewer(dir);
  const stdout = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 0, stdout);
  assert.match(result.stdout, /::notice::Open Code Review \(CI\): no reviewable code in the resolved range/);
  assert.match(result.stdout, /## Open Code Review \(CI\)/);
  assert.match(stdout, /every changed file in the resolved range is outside the review scope/);
  assert.match(stdout, /`docs\/cloudflare-migration\.md` - modified, excluded: `unsupported_ext`/);
  assert.match(stdout, /is \*\*not\*\* a clean verdict on code/);
  assert.match(result.stdout, /output status=not_applicable/);
  assert.match(result.stdout, /output gate=passed/);
  assert.equal(existsSync(join(dir, "review-ran")), false, "no review may run when nothing is reviewable");
  assert.equal(
    existsSync(join(dir, ".opencodereview", "reports", "ci-review.json")),
    false,
    "the not-applicable path must not leave a report for the notify lane to publish",
  );
});

test("a hosted run consumes the gate outputs and step summary from the Actions files", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-sinks-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  writePreviewStub(
    dir,
    JSON.stringify({
      files: [
        {
          path: "docs/cloudflare-migration.md",
          status: "modified",
          will_review: false,
          exclude_reason: "unsupported_ext",
        },
      ],
      total_files: 1,
      reviewable_count: 0,
      excluded_count: 1,
    }),
  );

  // The hosted workflow reads the outputs and the summary from these two files,
  // not from the console fallback, so point the runner at temp files and assert
  // what it really wrote. The files live under the per-test temp dir, so the
  // after-hook removes them and nothing lands in the repository.
  const outputPath = join(dir, "github-output.txt");
  const summaryPath = join(dir, "github-step-summary.md");
  const result = runReviewer(dir, { GITHUB_OUTPUT: outputPath, GITHUB_STEP_SUMMARY: summaryPath });
  const stdout = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 0, stdout);
  assert.ok(existsSync(outputPath), "the runner must write GITHUB_OUTPUT");
  const outputs = readFileSync(outputPath, "utf8");
  assert.match(outputs, /^status=not_applicable$/m);
  assert.match(outputs, /^gate=passed$/m);
  assert.match(outputs, /^files_reviewed=0$/m);
  assert.match(outputs, /^blocking=0$/m);
  assert.match(outputs, /^partial=false$/m);
  assert.doesNotMatch(
    result.stdout,
    /output status=/,
    "with GITHUB_OUTPUT set the outputs go to the file, not the console fallback",
  );

  assert.ok(existsSync(summaryPath), "the runner must write GITHUB_STEP_SUMMARY");
  const summary = readFileSync(summaryPath, "utf8");
  assert.match(summary, /## Open Code Review \(CI\)/);
  assert.match(summary, /every changed file in the resolved range is outside the review scope/);
  assert.match(summary, /`docs\/cloudflare-migration\.md` - modified, excluded: `unsupported_ext`/);
  assert.ok(result.stdout.endsWith(summary), "the step summary file must match the echoed summary");
  assert.equal(existsSync(join(dir, "review-ran")), false, "the stub review must not run");
});

test("a preview counter of zero cannot stop a review whose file will be reviewed", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-negative-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  // The counters say "nothing to review" while the file list says otherwise.
  writePreviewStub(
    dir,
    JSON.stringify({
      files: [{ path: "scripts/a.mjs", status: "modified", will_review: true }],
      total_files: 1,
      reviewable_count: 0,
      excluded_count: 0,
    }),
  );

  const result = runReviewer(dir);
  const stdout = `${result.stdout}${result.stderr}`;

  assert.ok(existsSync(join(dir, "review-ran")), `the review must still run: ${stdout}`);
  assert.doesNotMatch(result.stdout, /output status=not_applicable/, stdout);
  // The stub writes no report, so the run then fails closed on the missing report.
  assert.equal(result.status, 1, stdout);
  assert.match(stdout, /produced no report file/);
});

test("an unreadable or empty preview fails closed and never reaches the review", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const cases = [
    ["not-json", "not json at all", /scope preview did not return JSON/],
    ["missing-counts", JSON.stringify({ files: [] }), /preview\.total_files must be an integer >= 0/],
    ["no-files", JSON.stringify({ files: [], total_files: 0, reviewable_count: 0, excluded_count: 0 }), /NOT REVIEWED/],
  ];

  for (const [label, payload, expected] of cases) {
    const dir = mkdtempSync(join(tmpdir(), `ocr-ci-runner-${label}-`));
    context.after(() => rmSync(dir, { recursive: true, force: true }));
    writePreviewStub(dir, payload);

    const result = runReviewer(dir);
    const stdout = `${result.stdout}${result.stderr}`;

    assert.equal(result.status, 1, `${label}: ${stdout}`);
    assert.match(result.stdout, /^::error::/m, label);
    assert.match(stdout, expected, label);
    assert.match(result.stdout, /output gate=failed/, label);
    assert.equal(existsSync(join(dir, "review-ran")), false, `${label}: the review must not run`);
  }
});

test("a failing preview publishes neither the key nor unbounded stderr", { skip: process.platform === "win32" ? "POSIX executable fixture; exercised by Linux CI" : false }, (context) => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-ci-runner-stderr-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  // A stand-in CLI that answers the preview with a long, key-bearing stderr
  // dump and a non-zero exit. runReviewer hands it the same literal key as
  // OPENCODE_GO_API_KEY, so any leak would be visible in the assertions below.
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(
    join(dir, "node_modules", ".bin", "ocr"),
    [
      "#!/bin/bash",
      'if [[ " $* " == *" --preview "* ]]; then',
      "  printf 'boom sk-test-not-real\\n' >&2",
      "  printf '%s\\n' \"$(printf 'x%.0s' {1..4000})\" >&2",
      "  exit 3",
      "fi",
      "touch review-ran",
      "exit 0",
    ].join("\n"),
    { mode: 0o755 },
  );

  // The step-summary file is the sink a hosted run publishes, so write it and
  // assert the redaction reached the file rather than only stdout.
  const summaryPath = join(dir, "github-step-summary.md");
  const result = runReviewer(dir, { GITHUB_STEP_SUMMARY: summaryPath });
  const stdout = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1, stdout);
  assert.doesNotMatch(stdout, /sk-test-not-real/, "the key must never reach published output");
  assert.match(stdout, /\[REDACTED\]/);
  assert.match(stdout, /the OCR scope preview could not run \(exit status 3\)/);
  assert.doesNotMatch(stdout, /x{400}/, "raw stderr is truncated before it is published");
  assert.equal(existsSync(join(dir, "review-ran")), false, "the review must not run");

  assert.ok(existsSync(summaryPath), "the failing run must still write GITHUB_STEP_SUMMARY");
  const summary = readFileSync(summaryPath, "utf8");
  assert.ok(!summary.includes("sk-test-not-real"), "the key must not reach the step summary file");
  assert.ok(
    !/\bsk-[A-Za-z0-9_-]{8,}/.test(summary),
    "no sk- style token may reach the step summary file",
  );
  assert.match(summary, /\[REDACTED\]/);
  assert.doesNotMatch(summary, /x{400}/, "the raw stderr must stay truncated in the file too");
});

test("notify isolates webhook failures and still prepares the PR comment", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const result = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      GITHUB_SERVER_URL: "https://github.com",
      OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook",
      OCR_AGENT_WEBHOOK_SECRET: "secret-not-real",
    },
    paths,
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    log: () => {},
  });
  assert.equal(result.status, "reviewed");
  assert.equal(result.outputs.has_findings, "true");
  assert.equal(result.outputs.webhook_error, "network_error");
  assert.equal(result.outputs.pr_comment_path, paths.commentPath);
  assert.ok(existsSync(paths.payloadPath));
  assert.match(readFileSync(paths.commentPath, "utf8"), /Missing allowlist check/);
});

test("webhook signature is an exact HMAC over the serialized body", async () => {
  const secret = "webhook-secret-under-test";
  const body = { version: 1, event: "ocr.findings.critical_high", findings: [{ path: "a,b:c.mjs", content: "50% broken" }] };
  const calls = [];
  await postWebhook("https://example.invalid/hook", secret, body, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 204, text: async () => "" };
    },
  });

  assert.equal(calls.length, 1);
  const expectedBody = JSON.stringify(body);
  assert.equal(calls[0].init.body, expectedBody);
  const expectedSignature = `sha256=${createHmac("sha256", secret).update(expectedBody).digest("hex")}`;
  assert.equal(calls[0].init.headers["x-ocr-signature-256"], expectedSignature);

  // No secret means no signature header, and the body still serializes once.
  const unsigned = [];
  await postWebhook("https://example.invalid/hook", "", body, {
    fetchImpl: async (url, init) => {
      unsigned.push({ url, init });
      return { ok: true, status: 204, text: async () => "" };
    },
  });
  assert.equal(unsigned[0].init.headers["x-ocr-signature-256"], undefined);
  assert.equal(unsigned[0].init.body, expectedBody);
});

test("optional channels are bounded by a timeout and refuse redirects", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const webhookInits = [];
  const timedOut = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook",
    },
    paths,
    fetchImpl: async (url, init) => {
      webhookInits.push(init);
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    },
    log: () => {},
  });
  assert.equal(timedOut.outputs.webhook_error, "timeout");
  assert.equal(timedOut.outputs.pr_comment_path, paths.commentPath);
  assert.equal(webhookInits[0].redirect, "error");
  assert.ok(webhookInits[0].signal instanceof AbortSignal);
  assert.ok(CHANNEL_TIMEOUT_MS <= 30_000);

  const dispatchInits = [];
  const dispatchTimeout = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      OCR_AGENT_REPOSITORY_DISPATCH: "true",
      GITHUB_TOKEN: "ghs_test",
    },
    paths,
    fetchImpl: async (url, init) => {
      dispatchInits.push(init);
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    },
    log: () => {},
  });
  assert.equal(dispatchTimeout.outputs.dispatch_error, "timeout");
  assert.equal(dispatchInits[0].redirect, "error");
  assert.ok(dispatchInits[0].signal instanceof AbortSignal);

  await assert.rejects(
    () => postWebhook("https://example.invalid/hook", "", {}, { fetchImpl: async () => ({ ok: false, status: 302 }) }),
    /webhook failed \(http_302\)/,
  );
  await assert.rejects(
    () => repositoryDispatch("ghs_test", "o/r", {}, { fetchImpl: async () => ({ ok: false, status: 404 }) }),
    /dispatch failed \(http_404\)/,
  );
});

test("remote response bodies never reach the workflow command stream", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const notes = [];
  const result = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      OCR_AGENT_WEBHOOK_URL: "https://example.invalid/hook",
    },
    paths,
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      text: async () => "trusted-looking body\n::error::injected-by-remote",
    }),
    log: text => notes.push(text),
  });
  const printed = notes.join("\n");
  assert.equal(result.outputs.webhook_error, "http_500");
  assert.ok(!printed.includes("::error::injected-by-remote"));
  assert.ok(!printed.includes("trusted-looking body"));
  assert.equal(sanitizeForCommandStream("ok\n::error::x"), "ok\n ::error::x");
});

test("notify rejects a report for a different revision than the run expects", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const result = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", OCR_EXPECTED_HEAD_SHA: "9".repeat(40) },
    paths,
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(result.outputs.status, "invalid_report");
  assert.equal(result.outputs.has_findings, "false");
  assert.equal(result.outputs.pr_comment_path, "");
  assert.ok(!existsSync(paths.commentPath));

  const accepted = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", OCR_EXPECTED_HEAD_SHA: HEAD_SHA },
    paths,
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(accepted.outputs.status, "reviewed");
  assert.equal(accepted.outputs.has_findings, "true");
});

test("notify keeps the comment when repository_dispatch fails and never leaks the token", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const token = "ghs_token_that_must_not_leak";
  const calls = [];
  const result = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      GITHUB_SERVER_URL: "https://github.com",
      OCR_AGENT_REPOSITORY_DISPATCH: "true",
      GITHUB_TOKEN: token,
    },
    paths,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: false, status: 403, text: async () => "Forbidden" };
    },
    log: () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.github.com/repos/o/r/dispatches");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${token}`);
  assert.equal(
    calls[0].init.headers["x-github-api-version"],
    "2022-11-28",
    "dispatch must use the API version GitHub documents as selectable",
  );
  assert.equal(result.outputs.dispatch_error, "http_403");
  assert.equal(result.outputs.pr_comment_path, paths.commentPath);
  assert.ok(!JSON.stringify(result.outputs).includes(token));
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.event_type, "ocr_findings");
  assert.ok(Object.keys(body.client_payload).length <= 10);
});

test("notify sends the dispatch when the token has the required scope", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const calls = [];
  const result = await notifyWithDefaults({
    env: {
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      OCR_AGENT_REPOSITORY_DISPATCH: "true",
      GITHUB_TOKEN: "ghs_ok",
    },
    paths,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 204, text: async () => "" };
    },
    log: () => {},
  });
  assert.equal(result.outputs.dispatch_sent, "true");
  assert.equal(calls.length, 1);
});

test("notify skips dispatch without a token and reports missing reports", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify(reportFixture({ comments: [highFinding()] })));
  const skipped = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r", OCR_AGENT_REPOSITORY_DISPATCH: "true" },
    paths,
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(skipped.outputs.dispatch_skipped, "no_token");

  const missing = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r" },
    paths: { ...paths, reportPath: join(paths.dir, "absent.json") },
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(missing.outputs.status, "no_report");
  assert.equal(missing.outputs.has_findings, "false");
});

test("notify refuses to build a comment from an invalid report", async (context) => {
  const paths = tempPaths(context);
  writeFileSync(paths.reportPath, JSON.stringify({ status: "complete", summary: { files_reviewed: 1 }, comments: [{ severity: "nonsense" }] }));
  const result = await notifyWithDefaults({
    env: { GITHUB_REPOSITORY: "o/r" },
    paths,
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
    log: () => {},
  });
  assert.equal(result.outputs.status, "invalid_report");
  assert.equal(result.outputs.pr_comment_path, "");
  assert.ok(!existsSync(paths.commentPath));
});

test("loadCiReport surfaces unreadable reports", () => {
  assert.throws(() => loadCiReport(join(tmpdir(), "definitely-missing-ocr-report.json")), /cannot read/);
});

test("runner outputs derive the gate from the final exit code for every path", () => {
  const outputsFor = (parsed, options = {}) => {
    const result = summarizeRun(parsed, options);
    return buildRunOutputs({
      status: result.status,
      exitCode: result.exitCode,
      filesReviewed: parsed.filesReviewed,
      blocking: parsed.blocking.length,
      partial: parsed.partial,
    });
  };

  const clean = outputsFor(parseCiReport(reportFixture()));
  assert.equal(clean.gate, "passed");

  const advisoryFindings = outputsFor(parseCiReport(reportFixture({ comments: [highFinding()] })));
  assert.equal(advisoryFindings.gate, "passed", "advisory findings must not fail the gate");
  assert.equal(advisoryFindings.blocking, "1");

  const gatedFindings = outputsFor(parseCiReport(reportFixture({ comments: [highFinding()] })), { mergeGate: true });
  assert.equal(gatedFindings.gate, "failed");

  const partial = outputsFor(
    parseCiReport(reportFixture({ coverage: coverageFixture({ selected: 2, completed: 1, failed: 1 }) })),
  );
  assert.equal(partial.gate, "failed", "a partial review exits 1 and must not report a passed gate");

  const empty = parseCiReport(
    reportFixture({
      status: "skipped",
      filesReviewed: 0,
      terminalState: "skipped",
      coverage: coverageFixture({ selected: 0, completed: 0 }),
    }),
  );
  assert.equal(outputsFor(empty).gate, "failed");
  assert.equal(outputsFor(empty, { allowEmptyReview: true }).gate, "passed");

  // Error paths, including the CLI-error override, are failures by construction.
  assert.equal(buildRunOutputs({ status: "error", exitCode: 1 }).gate, "failed");
  assert.equal(buildRunOutputs({ status: "reviewed", exitCode: 0 }).gate, "passed");
});

test("PR comments render file-level findings with line 1 instead of null", () => {
  const parsed = parseCiReport(reportFixture({ comments: [highFinding({ start_line: 0, end_line: 0 })] }));
  const base = {
    report: parsed.report,
    blocking: parsed.blocking,
    bySeverity: parsed.bySeverity,
    github: { repository: "o/r", run_id: "7" },
    review: {
      status: "reviewed",
      files_reviewed: parsed.filesReviewed,
      terminal_state: parsed.terminalState,
      partial: parsed.partial,
      coverage: parsed.coverage,
    },
  };
  const comment = buildPrComment(buildAgentPayload(base));
  assert.match(comment, /server\/provider-http\.mjs:1/);
  assert.ok(!comment.includes("null"), "findings comment must not print a null line number");

  const partialComment = buildPrComment(
    buildAgentPayload({ ...base, review: { ...base.review, status: "partial", partial: true } }),
  );
  assert.match(partialComment, /server\/provider-http\.mjs:1/);
  assert.ok(!partialComment.includes("null"), "partial comment must not print a null line number");
});

test("report findings cannot inject Markdown or HTML into rendered handoff text", () => {
  const hostile = highFinding({
    path: "server/`fence`</code><img src=x onerror=alert(1)>.mjs",
    content: "![pixel](https://evil.example/track.png) <b>bold</b> ```fence``` & <script>alert(1)</script>",
  });
  const parsed = parseCiReport(reportFixture({ comments: [hostile] }));
  const base = {
    report: parsed.report,
    blocking: parsed.blocking,
    bySeverity: parsed.bySeverity,
    github: { repository: "o/r", run_id: "7" },
    review: {
      status: "reviewed",
      files_reviewed: parsed.filesReviewed,
      terminal_state: parsed.terminalState,
      partial: parsed.partial,
      coverage: parsed.coverage,
    },
  };

  const rendered = [
    buildPrComment(buildAgentPayload(base)),
    summarizeRun(parsed, {}).summary,
  ];
  for (const body of rendered) {
    assert.ok(body.includes("(no text)") === false, "content is present, so the placeholder must not appear");
    assert.ok(!body.includes("<img"), "raw HTML must not survive into rendered Markdown");
    assert.ok(!body.includes("<script"), "raw HTML must not survive into rendered Markdown");
    assert.ok(!body.includes("!["), "image syntax must not survive into rendered Markdown");
    assert.ok(!body.includes("```"), "code fences must not survive into rendered Markdown");
    assert.ok(body.includes("&lt;img"), "escaped HTML should still be visible as text");
  }
  assert.equal(escapeMarkdownInline("a`b<c>d&e"), "a'b&lt;c&gt;d&amp;e");
});

function readOcrWorkflow() {
  return readFileSync(new URL("../.github/workflows/ocr-review.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
}

function splitOcrJobs(workflow) {
  const [reviewSection, notifySection] = workflow.split(/\n {2}notify:\n/);
  assert.ok(reviewSection && notifySection, "workflow should define review and notify jobs");
  return [reviewSection, notifySection];
}

test("ocr workflow has no cron and only a workflow_dispatch trigger", () => {
  const workflow = readOcrWorkflow();
  const triggerBlock = workflow.slice(0, workflow.indexOf("\npermissions:"));
  assert.ok(triggerBlock.length > 0, "the trigger block must precede the workflow permissions");

  assert.match(triggerBlock, /^on:\n/m);
  assert.match(triggerBlock, /^ {2}workflow_dispatch:\n/m);
  // GitHub's scheduler dropped the scheduled event, so the nightly trigger is
  // an operator-side dispatch with range=auto; no cron remains in the file.
  assert.doesNotMatch(triggerBlock, /^ {2}schedule:\n/m);
  assert.doesNotMatch(triggerBlock, /cron:/);
  // No per-pull-request and no per-push review remains.
  assert.doesNotMatch(triggerBlock, /pull_request:/);
  assert.doesNotMatch(triggerBlock, /push:/);
  assert.doesNotMatch(triggerBlock, /branches:/);

  // `range=auto` is the run-time base resolution the nightly automation sends.
  assert.match(
    triggerBlock,
    /^ {6}range:\n {8}description: "Set to 'auto' to review everything since the last successful review of the default branch"\n {8}required: false\n {8}default: ""$/m,
  );

  // The manual-dispatch inputs stay byte-for-byte as they were.
  assert.ok(
    workflow.includes(
      [
        "  workflow_dispatch:",
        "    inputs:",
        "      from:",
        '        description: "Optional base ref or SHA for a range review (requires to)"',
        "        required: false",
        '        default: ""',
        "      to:",
        '        description: "Optional head ref or SHA for a range review (requires from)"',
        "        required: false",
        '        default: ""',
        "",
      ].join("\n"),
    ),
    "the workflow_dispatch from/to inputs must be unchanged",
  );
});

test("ocr workflow keeps the fail-closed review architecture", () => {
  const workflow = readOcrWorkflow();
  const [reviewSection, notifySection] = splitOcrJobs(workflow);

  // The review job holds contents:read plus actions:read, and nothing anywhere
  // holds pull-requests:write now that the PR path is gone.
  assert.match(reviewSection, /permissions:\n {6}contents: read\n {6}actions: read/);
  assert.doesNotMatch(workflow, /pull-requests: write/);
  assert.doesNotMatch(workflow, /gh pr comment/);
  assert.doesNotMatch(workflow, /Comment on pull request/);
  // No pull-request trigger, permission or context survives anywhere.
  assert.doesNotMatch(workflow, /pull_request/);

  // Every checkout keeps credentials out of .git/config, and every action is
  // pinned to a 40-character SHA (never a floating tag).
  const checkoutCount = (workflow.match(/uses: actions\/checkout@/g) ?? []).length;
  assert.equal(checkoutCount, 2, "review and notify each check out once");
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, checkoutCount);
  const pins = [...workflow.matchAll(/uses: (actions\/[a-z-]+)@([0-9a-f]+)/g)];
  assert.equal(pins.length, 6, "every pinned action in both jobs");
  for (const [, action, sha] of pins) {
    assert.equal(sha.length, 40, `${action} must be pinned to a 40-character SHA`);
  }
  assert.doesNotMatch(workflow, /uses: actions\/[a-z-]+@v\d/);

  // Fail-closed plumbing stays in place on the review side.
  assert.match(reviewSection, /continue-on-error: true/);
  assert.match(reviewSection, /OCR_EXPECTED_HEAD: \$\{\{ steps\.range\.outputs\.expected_head \}\}/);
  // A key that only exists as a repository (non-secret) variable needs an
  // explicit opt-in, and the fallback must mask the value before exporting it.
  assert.match(reviewSection, /OCR_ALLOW_VARIABLE_KEY: \$\{\{ vars\.OCR_ALLOW_VARIABLE_KEY \|\| 'false' \}\}/);
  assert.match(reviewSection, /if \[ "\$\{OCR_ALLOW_VARIABLE_KEY\}" != "true" \]; then/);
  assert.match(reviewSection, /add-mask::\$\{OPENCODE_GO_API_KEY_VAR\}/);
  assert.match(reviewSection, /OCR_MERGE_GATE: \$\{\{ vars\.OCR_MERGE_GATE \|\| 'false' \}\}/);
  assert.match(reviewSection, /OCR_ALLOW_EMPTY_REVIEW: \$\{\{ vars\.OCR_ALLOW_EMPTY_REVIEW \|\| '' \}\}/);
  // The subscription is the only key the lane may accept.
  assert.doesNotMatch(reviewSection, /DEEPSEEK/);
  // The job exposes the range mode and whether a report was produced.
  assert.match(reviewSection, /mode: \$\{\{ steps\.range\.outputs\.mode \}\}/);
  assert.match(reviewSection, /reviewed: \$\{\{ steps\.reviewed\.outputs\.reviewed \}\}/);

  // The notify job keeps the trusted checkout, the trusted-script check, the
  // artifact download, the expected-head binding, and the handoff upload.
  assert.match(notifySection, /if: always\(\) && needs\.review\.outputs\.reviewed == 'true'/);
  assert.match(notifySection, /contents: write/);
  // The notify job still checks out a trusted ref, never an untrusted one.
  assert.match(notifySection, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(notifySection, /persist-credentials: false/);
  assert.match(notifySection, /if \[ -f scripts\/ocr-ci-notify\.mjs \]; then/);
  assert.match(notifySection, /name: ocr-ci-review-\$\{\{ github\.run_id \}\}/);
  assert.match(notifySection, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(notifySection, /OCR_EXPECTED_HEAD_SHA: \$\{\{ needs\.review\.outputs\.expected_head \}\}/);
  assert.match(notifySection, /node scripts\/ocr-ci-notify\.mjs/);
  assert.match(notifySection, /name: ocr-agent-handoff-\$\{\{ github\.run_id \}\}/);
  assert.doesNotMatch(notifySection, /uses: actions\/[a-z-]+@v\d/);

  assert.doesNotMatch(workflow, /DEEPSEEK/);
});

test("ocr workflow resolves the auto base from the previous successful run", () => {
  const [reviewSection] = splitOcrJobs(readOcrWorkflow());

  // The job reads run history with the workflow token, so it holds actions:read.
  assert.match(reviewSection, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  // The base lookup is trigger-agnostic but branch-pinned: the last successful
  // review OF THE DEFAULT BRANCH, whatever triggered it. The event filter is
  // what had to go; --branch, --status=success and --limit=1 keep it honest.
  const lookup = (reviewSection.match(/gh run list[^\n]*/) ?? [""])[0];
  assert.match(lookup, /--workflow=ocr-review\.yml/);
  assert.doesNotMatch(lookup, /--event=/, "the base lookup must not filter by event");
  // The branch comes from the same source as the checkout ref, so a renamed
  // default branch cannot leave the lookup matching nothing.
  assert.match(lookup, /--branch "\$DEFAULT_BRANCH"/, "the base lookup must use the DEFAULT_BRANCH variable");
  assert.doesNotMatch(lookup, /--branch main/, "the base lookup must not hardcode a branch name");
  assert.doesNotMatch(lookup, /--branch \w/, "the base lookup must not inline a branch literal");
  assert.match(lookup, /--status=success/);
  assert.match(lookup, /--limit=1/);
  // The jq fallback keeps a zero-match repository on an empty string, not the
  // literal `null`, which would resolve as a bogus base.
  assert.match(lookup, /--json headSha --jq '\.\[0\]\.headSha \/\/ ""'/);
  assert.doesNotMatch(reviewSection, /--event=schedule/);

  // A failing lookup fails the run instead of quietly falling back: the old
  // `2>/dev/null || true` swallow is gone, the exit status is checked, and a
  // non-zero exit reports an error and stops.
  const autoBranch = reviewSection.slice(
    reviewSection.indexOf("            auto)"),
    reviewSection.indexOf("            manual)"),
  );
  assert.ok(autoBranch.length > 0, "the auto branch should be found");
  assert.doesNotMatch(autoBranch, /\|\| true/, "the lookup must not swallow its own failure");
  // The probe's stderr is suppressed on purpose; the lookup's is not.
  assert.doesNotMatch(lookup, /2>\/dev\/null/);
  assert.match(autoBranch, /if \[ -n "\$previous" \] && git merge-base --is-ancestor "\$previous" HEAD 2>\/dev\/null; then/);
  assert.match(autoBranch, /gh_status=\$\?/);
  assert.match(autoBranch, /if \[ "\$gh_status" -ne 0 \]; then/);
  assert.match(autoBranch, /::error::The OCR base lookup failed/);
  assert.ok(
    autoBranch.indexOf("::error::The OCR base lookup failed") <
      autoBranch.indexOf("exit 1"),
    "the lookup failure must exit non-zero after reporting the cause",
  );
  // The previous head is accepted only while it is still an ancestor of HEAD.
  assert.match(reviewSection, /git merge-base --is-ancestor "\$previous" HEAD/);
  // Otherwise the base is the newest commit before the 24-hour window.
  assert.match(reviewSection, /git rev-list -1 --before='24 hours ago' HEAD/);
  // The chosen base is announced.
  assert.match(reviewSection, /::notice::Review base is the head of the most recent successful review of main/);

  // Every mode=none condition is present: no base, base == head, empty diff.
  assert.match(reviewSection, /if \[ -z "\$base" \]; then\n {16}mode=none/);
  assert.match(reviewSection, /elif \[ "\$base" = "\$HEAD_SHA" \]; then\n {16}mode=none/);
  assert.match(reviewSection, /elif \[ -z "\$\(git diff --name-only "\$base\.\.\$HEAD_SHA"\)" \]; then\n {16}mode=none/);
  // A quiet night still records why, and its head, without resolving a range.
  assert.match(reviewSection, /if \[ "\$mode" = "none" \]; then[\s\S]*?expected_head="\$HEAD_SHA"/);
  assert.match(reviewSection, /echo "mode=\$mode"/);
  assert.match(reviewSection, /echo "reason=\$reason"/);
  // The manual-dispatch fallback is untouched.
  assert.match(reviewSection, /Manual dispatch without inputs reviews the dispatched commit/);

  // The step handles exactly two resolution shapes: the auto base resolution
  // (the nightly trigger, or a dispatch that passes range=auto) and the manual
  // catch-all. The dead pull-request and push plumbing is gone.
  const rangeStep = reviewSection.slice(
    reviewSection.indexOf("name: Resolve review range"),
    reviewSection.indexOf("name: Skip review (nothing new on main)"),
  );
  assert.ok(rangeStep.length > 0, "the range step should be found");
  assert.doesNotMatch(rangeStep, /pull_request/i);
  assert.doesNotMatch(rangeStep, /push/i);
  assert.doesNotMatch(rangeStep, /PR_[A-Z_]+/);
  assert.doesNotMatch(rangeStep, /PUSH_BEFORE/);
  assert.equal((rangeStep.match(/^ {12}(?:\w+|\*)\)$/gm) ?? []).length, 2);
  assert.match(rangeStep, /^ {12}auto\)$/m);
  assert.match(rangeStep, /^ {12}manual\)$/m);
  // The branch is declared in this step's env and read by the lookup, so both
  // the checkout ref and the lookup follow the repository default branch.
  assert.match(rangeStep, /DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);

  // The range input is opt-in and fail-closed: the step reads it from the
  // dispatch inputs, selects auto for either the schedule event or range=auto,
  // and stops on any other non-empty value instead of falling through to manual.
  assert.match(rangeStep, /INPUT_RANGE: \$\{\{ inputs\.range \}\}/);
  assert.match(
    rangeStep,
    /if \[ "\$EVENT_NAME" = "schedule" \] \|\| \[ "\$INPUT_RANGE" = "auto" \]; then\n {12}resolution=auto\n {10}else\n {12}resolution=manual\n {10}fi/,
  );
  assert.match(rangeStep, /case "\$resolution" in/);
  assert.doesNotMatch(rangeStep, /case "\$EVENT_NAME" in/);
  const rangeGuard = rangeStep.slice(
    rangeStep.indexOf('if [ -n "$INPUT_RANGE" ]'),
    rangeStep.indexOf('case "$resolution" in'),
  );
  assert.ok(rangeGuard.length > 0, "the range guard should be found");
  assert.match(rangeGuard, /::error::Unknown range input/);
  assert.ok(
    rangeGuard.indexOf("::error::Unknown range input") < rangeGuard.indexOf("exit 1"),
    "an unknown range input must exit non-zero after reporting the cause",
  );
});

test("ocr workflow skips every paid step when there is nothing new", () => {
  const workflow = readOcrWorkflow();
  const [reviewSection, notifySection] = splitOcrJobs(workflow);

  // The skip path names the reason and the commit, and is green and free.
  const skipStep = reviewSection.slice(
    reviewSection.indexOf("name: Skip review (nothing new on main)"),
    reviewSection.indexOf("name: Run OCR diff review"),
  );
  assert.match(skipStep, /if: steps\.range\.outputs\.mode == 'none'/);
  assert.match(skipStep, /Nothing new on main since/);
  assert.match(skipStep, /GITHUB_STEP_SUMMARY/);
  assert.match(skipStep, /::notice::/);

  // The OCR command, the artifact upload and the enforce step all carry the
  // mode gate, so nothing that costs anything can run on a quiet night.
  assert.match(reviewSection, /if: steps\.range\.outputs\.mode != 'none'\n {8}continue-on-error: true/);
  assert.match(
    reviewSection,
    /if: always\(\) && steps\.range\.outputs\.mode != 'none'\n {8}uses: actions\/upload-artifact@/,
  );
  assert.match(reviewSection, /if: steps\.range\.outputs\.mode != 'none' && steps\.ocr\.outcome == 'failure'/);

  // The OCR step is gated too, so neither a key lookup nor a model call can
  // happen when mode=none.
  const ocrStep = reviewSection.slice(
    reviewSection.indexOf("name: Run OCR diff review"),
    reviewSection.indexOf("name: Record review outcome"),
  );
  assert.match(ocrStep, /id: ocr\n {8}if: steps\.range\.outputs\.mode != 'none'/);
  assert.match(ocrStep, /npm run ocr:ci/);
  assert.match(ocrStep, /OPENCODE_GO_API_KEY/);

  // The notify job only runs when the review produced a report.
  assert.match(notifySection, /if: always\(\) && needs\.review\.outputs\.reviewed == 'true'/);
  assert.doesNotMatch(workflow, /needs\.review\.result != 'skipped'/);
});

test("ocr workflow does the unpaid work before the review decision", () => {
  const [reviewSection] = splitOcrJobs(readOcrWorkflow());
  const at = (needle) => {
    const index = reviewSection.indexOf(needle);
    assert.notEqual(index, -1, `expected to find ${needle}`);
    return index;
  };

  const checkout = at("uses: actions/checkout@");
  const setupNode = at("uses: actions/setup-node@");
  const range = at("name: Resolve review range");
  const install = at("- run: npm ci");
  const ocr = at("name: Run OCR diff review");
  const upload = at("name: Upload OCR report");
  const enforce = at("name: Enforce OCR result");

  // A quiet night costs a checkout and a `git`/`gh` decision, and nothing else.
  assert.ok(checkout < setupNode && setupNode < range, "checkout and setup-node come first");
  assert.ok(range < install, "npm ci must not run before the range is resolved");
  assert.ok(install < ocr, "the install precedes the review");
  assert.ok(ocr < upload && upload < enforce, "the upload and the enforce step stay last");
  assert.doesNotMatch(reviewSection.slice(0, range), /npm ci/, "the install must not precede the decision");

  // Both paid steps are gated on the decision.
  assert.match(reviewSection, /- run: npm ci\n {8}if: steps\.range\.outputs\.mode != 'none'/);
  assert.match(reviewSection, /id: ocr\n {8}if: steps\.range\.outputs\.mode != 'none'/);
});

test("ocr workflow keeps the key inside the single review step", () => {
  const workflow = readOcrWorkflow();
  const [reviewSection] = splitOcrJobs(workflow);

  // No separate key step, and no handoff through the job environment: `npm ci`
  // runs dependency lifecycle scripts, so the key must never be in the
  // environment of anything but the one step that uses it.
  assert.doesNotMatch(workflow, /id: key/);
  assert.doesNotMatch(workflow, /GITHUB_ENV/);
  assert.doesNotMatch(workflow, /OPENCODE_GO_API_KEY<</);

  const ocrStep = reviewSection.slice(
    reviewSection.indexOf("name: Run OCR diff review"),
    reviewSection.indexOf("name: Record review outcome"),
  );
  assert.ok(ocrStep.length > 0, "the OCR step should be found");
  // The step carries its own gate and the whole key block.
  assert.match(ocrStep, /if: steps\.range\.outputs\.mode != 'none'/);
  assert.match(ocrStep, /OPENCODE_GO_API_KEY: \$\{\{ secrets\.OPENCODE_GO_API_KEY \}\}/);
  assert.match(ocrStep, /OPENCODE_GO_API_KEY_VAR: \$\{\{ vars\.OPENCODE_GO_API_KEY \}\}/);
  assert.match(ocrStep, /OCR_ALLOW_VARIABLE_KEY: \$\{\{ vars\.OCR_ALLOW_VARIABLE_KEY \|\| 'false' \}\}/);
  assert.match(ocrStep, /if \[ "\$\{OCR_ALLOW_VARIABLE_KEY\}" != "true" \]; then/);
  assert.match(ocrStep, /add-mask::\$\{OPENCODE_GO_API_KEY_VAR\}/);
  assert.match(ocrStep, /OPENCODE_GO_API_KEY is not set\./);
  assert.match(ocrStep, /npm run ocr:ci/);

  // Every mention of the key name in the whole workflow is inside that step.
  const everywhere = (workflow.match(/OPENCODE_GO_API_KEY/g) ?? []).length;
  const inStep = ocrStep.match(/OPENCODE_GO_API_KEY/g) ?? [];
  assert.ok(everywhere > 0, "the key name must appear");
  assert.equal(everywhere, inStep.length, "OPENCODE_GO_API_KEY must appear only inside the OCR step");
});

test("ocr workflow checks out the default branch in both jobs", () => {
  const workflow = readOcrWorkflow();
  const [reviewSection, notifySection] = splitOcrJobs(workflow);

  // A manual dispatch can name any ref, so neither the job that holds the
  // review key nor the job that holds contents:write may check that ref out.
  for (const [jobName, section] of [["review", reviewSection], ["notify", notifySection]]) {
    const checkout = section.indexOf("uses: actions/checkout@");
    assert.notEqual(checkout, -1, `${jobName} should check out`);
    const block = section.slice(checkout, checkout + 400);
    assert.match(
      block,
      /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/,
      `${jobName} must check out the default branch`,
    );
    assert.match(block, /persist-credentials: false/);
  }
  assert.equal(
    (workflow.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(workflow, /ref: \$\{\{ github\.sha \}\}/, "no checkout may use a bare github.sha ref");
  assert.doesNotMatch(workflow, /ref: \$\{\{ github\.event\.pull_request/);
});
