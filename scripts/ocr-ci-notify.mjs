import { createHmac } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  REPORT_PATH,
  assertReportMatches,
  buildAgentPayload,
  buildDispatchPayload,
  buildPrComment,
  loadCiReport,
  sanitizeForCommandStream,
  writeGithubOutputs,
} from "./ocr-ci-report.mjs";

export const PAYLOAD_PATH = ".opencodereview/reports/ci-agent-payload.json";
export const COMMENT_PATH = ".opencodereview/reports/ci-agent-pr-comment.md";
export const CHANNEL_TIMEOUT_MS = 10_000;

/**
 * Channel failures carry a controlled code instead of remote text: response
 * bodies and raw error messages can contain newline + "::" sequences that
 * GitHub would execute as workflow commands.
 */
export class ChannelError extends Error {
  constructor(channel, code) {
    super(`${channel} failed (${code})`);
    this.name = "ChannelError";
    this.channel = channel;
    this.code = code;
  }
}

function channelFailure(channel, error) {
  if (error instanceof ChannelError) return error;
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return new ChannelError(channel, "timeout");
  if (typeof error?.status === "number") return new ChannelError(channel, `http_${error.status}`);
  return new ChannelError(channel, "network_error");
}

export function truncate(value, limit = 300) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

export function githubContext({ env = process.env, readFileImpl = readFileSync } = {}) {
  let event = {};
  const eventPath = env.GITHUB_EVENT_PATH;
  if (eventPath && existsSync(eventPath)) {
    try {
      event = JSON.parse(readFileImpl(eventPath, "utf8"));
    } catch {
      event = {};
    }
  }
  const pr = event.pull_request;
  return {
    repository: env.GITHUB_REPOSITORY ?? null,
    ref: env.GITHUB_REF ?? null,
    sha: env.GITHUB_SHA ?? null,
    run_id: env.GITHUB_RUN_ID ?? null,
    run_url: env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : null,
    pull_request: pr
      ? {
          number: pr.number ?? null,
          url: pr.html_url ?? null,
          head_ref: pr.head?.ref ?? null,
          head_sha: pr.head?.sha ?? null,
          base_ref: pr.base?.ref ?? null,
        }
      : null,
  };
}

export async function postWebhook(url, secret, body, { fetchImpl = fetch, timeoutMs = CHANNEL_TIMEOUT_MS } = {}) {
  const payload = JSON.stringify(body);
  const headers = { "content-type": "application/json", "user-agent": "nodehub-ocr-agent-handoff" };
  if (secret) headers["x-ocr-signature-256"] = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: payload,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw channelFailure("webhook", error);
  }
  if (!response.ok) throw new ChannelError("webhook", `http_${response.status}`);
}

/**
 * repository_dispatch created with the workflow GITHUB_TOKEN does start
 * workflows (GitHub documents workflow_dispatch/repository_dispatch as the
 * exceptions), so no extra credential is needed. The token must carry
 * "Contents: write" and the target workflow lives on the default branch.
 */
export async function repositoryDispatch(token, repo, body, { fetchImpl = fetch, timeoutMs = CHANNEL_TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        // 2022-11-28 is the version GitHub documents as the default and the one
        // the live API selected (x-github-api-version-selected) when a newer
        // docs-preview string was requested. Nothing here needs a newer version.
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({ event_type: "ocr_findings", client_payload: body }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw channelFailure("dispatch", error);
  }
  if (!response.ok) throw new ChannelError("dispatch", `http_${response.status}`);
}

/**
 * Notification lane. Never fails the run for an optional channel problem:
 * webhook and dispatch errors are recorded as outputs and reported in the
 * summary so the pull-request comment still gets prepared and published.
 */
export async function runNotify({ env = process.env, fetchImpl = fetch, paths = {}, log = console.log } = {}) {
  const reportPath = paths.reportPath ?? env.OCR_REPORT_PATH ?? REPORT_PATH;
  const payloadPath = paths.payloadPath ?? PAYLOAD_PATH;
  const commentPath = paths.commentPath ?? COMMENT_PATH;
  const outputs = {};
  const notes = [];
  const record = (name, value) => {
    outputs[name] = String(value);
  };

  const finish = (summary) => {
    if (summary) {
      const safe = sanitizeForCommandStream(summary);
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${safe}\n`);
      log(safe);
    }
    writeGithubOutputs(outputs, { path: env.GITHUB_OUTPUT, append: appendFileSync, log });
    return { outputs, status: outputs.status ?? "unknown" };
  };

  // Mandatory artifact binding: this lane publishes to privileged channels, so
  // it refuses to load or publish anything without the revision it must match.
  const expectedHeadSha = env.OCR_EXPECTED_HEAD_SHA?.trim() ?? "";
  if (!/^[0-9a-f]{40}$/i.test(expectedHeadSha)) {
    record("status", "invalid_expected_head");
    record("has_findings", "false");
    record("finding_count", "0");
    record("pr_comment_path", "");
    return finish(
      [
        "## OCR agent handoff",
        "",
        "No valid OCR_EXPECTED_HEAD_SHA (40-character hex commit) was provided for this run, so nothing was loaded, published, or sent.",
        "The notify job supplies it from the review job's resolved head revision; local runs must set it to the reviewed commit.",
      ].join("\n"),
    );
  }

  if (!existsSync(reportPath)) {
    record("status", "no_report");
    record("has_findings", "false");
    record("finding_count", "0");
    record("pr_comment_path", "");
    return finish(
      [
        "## OCR agent handoff",
        "",
        "No OCR report was produced for this run, so there is nothing to hand off.",
        "The review job carries the failure; this notification lane does not duplicate it.",
      ].join("\n"),
    );
  }

  let parsed;
  try {
    parsed = loadCiReport(reportPath);
    // The artifact is consumed by a privileged job, so verify the revision it
    // claims to describe instead of trusting the review job's outputs.
    assertReportMatches(parsed, { expectedHeadSha });
  } catch (error) {
    record("status", "invalid_report");
    record("has_findings", "false");
    record("finding_count", "0");
    record("pr_comment_path", "");
    return finish(
      [
        "## OCR agent handoff",
        "",
        "The OCR report failed schema validation, so no comment, webhook, or dispatch was sent.",
        "",
        `\`\`\`\n${truncate(error.message, 500)}\n\`\`\``,
      ].join("\n"),
    );
  }

  // Same priority as summarizeRun: a partial report outranks the skipped label,
  // otherwise failed file groups could be published as an empty review.
  const reviewStatus = parsed.partial ? "partial" : parsed.notReviewed ? "not_reviewed" : "reviewed";
  const github = githubContext({ env });
  const payload = buildAgentPayload({
    report: parsed.report,
    blocking: parsed.blocking,
    bySeverity: parsed.bySeverity,
    github,
    review: {
      status: reviewStatus,
      files_reviewed: parsed.filesReviewed,
      terminal_state: parsed.terminalState,
      partial: parsed.partial,
      coverage: parsed.coverage,
    },
  });

  mkdirSync(dirname(payloadPath), { recursive: true });
  writeFileSync(payloadPath, `${JSON.stringify(payload, null, 2)}\n`);
  const prComment = buildPrComment(payload);
  if (prComment) {
    mkdirSync(dirname(commentPath), { recursive: true });
    writeFileSync(commentPath, prComment);
  }

  record("status", reviewStatus);
  record("has_findings", parsed.blocking.length ? "true" : "false");
  record("finding_count", String(parsed.blocking.length));
  record("partial", String(parsed.partial));
  record("payload_path", payloadPath);
  record("pr_comment_path", prComment ? commentPath : "");

  // Anything that needs a human or agent look - blocking findings, a partial
  // review, or a review that did not run - goes to both optional channels.
  const handoffNeeded = parsed.blocking.length > 0 || parsed.partial || parsed.notReviewed;

  const webhookUrl = env.OCR_AGENT_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    notes.push("webhook: not configured");
  } else if (!handoffNeeded) {
    notes.push("webhook: skipped (nothing to hand off)");
  } else {
    try {
      await postWebhook(webhookUrl, env.OCR_AGENT_WEBHOOK_SECRET?.trim() || "", payload, { fetchImpl });
      record("webhook_sent", "true");
      notes.push("webhook: sent");
    } catch (error) {
      const failure = channelFailure("webhook", error);
      record("webhook_error", failure.code);
      notes.push(`webhook: failed (${failure.code}) - review and PR comment unaffected`);
    }
  }

  const dispatchRequested = env.OCR_AGENT_REPOSITORY_DISPATCH === "true";
  if (!dispatchRequested) {
    notes.push("repository_dispatch: disabled");
  } else if (!handoffNeeded) {
    notes.push("repository_dispatch: skipped (nothing to hand off)");
  } else if (!env.GITHUB_TOKEN) {
    record("dispatch_skipped", "no_token");
    notes.push("repository_dispatch: skipped (no GITHUB_TOKEN in this job)");
  } else if (!github.repository) {
    record("dispatch_skipped", "no_repository");
    notes.push("repository_dispatch: skipped (GITHUB_REPOSITORY is not set)");
  } else {
    try {
      await repositoryDispatch(env.GITHUB_TOKEN, github.repository, buildDispatchPayload(payload), { fetchImpl });
      record("dispatch_sent", "true");
      notes.push("repository_dispatch: sent");
    } catch (error) {
      const failure = channelFailure("dispatch", error);
      record("dispatch_error", failure.code);
      notes.push(`repository_dispatch: failed (${failure.code}) - review and PR comment unaffected`);
    }
  }

  notes.push(`PR comment: ${prComment ? "prepared" : "not needed"}`);
  return finish(
    [
      "## OCR agent handoff",
      "",
      `- Status: ${reviewStatus}`,
      `- Blocking findings: ${parsed.blocking.length}`,
      `- Files reviewed: ${parsed.filesReviewed}`,
      "",
      ...notes.map(note => `- ${note}`),
    ].join("\n"),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await runNotify();
}
