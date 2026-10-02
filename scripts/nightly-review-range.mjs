#!/usr/bin/env node
/**
 * Decide what the nightly code review should cover, and whether it should run
 * at all.
 *
 * A night when `main` has not moved must cost nothing, so the range is
 * resolved from git alone and the caller skips the model entirely when the
 * answer is "nothing to review". The other half of that trade is that a git
 * failure must never look like a quiet night: every command that fails for a
 * reason other than the one absent ref checked below is a hard error.
 *
 *   node scripts/nightly-review-range.mjs [--repo <path>] [--state <path>] [--json]
 *   node scripts/nightly-review-range.mjs [--repo <path>] [--state <path>] --mark-reviewed <sha>
 *
 * The decision is by ancestry, not by clock: the previous reviewed head is
 * reused while it is still an ancestor of head, and only a rewritten history
 * falls back to a time window. A fallback base that is empty or equal to head
 * means there is nothing new, and a base-to-head diff with no changed files
 * means the same.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { writePrivateFileSync } from "../server/private-file.mjs";

export const STATE_PATH = ".opencodereview/last-reviewed.json";
export const FALLBACK_WINDOW = "24 hours ago";
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const REMOTE_MAIN_REF = "refs/remotes/origin/main";

const NODE_FS = { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync };

/**
 * Run one git command and report its exit status instead of throwing.
 *
 * `rev-parse --verify --quiet` answers "absent" with exit status 1, so the
 * reader needs the status as a value rather than an exception; anything that is
 * not a git exit status at all (git missing, no such directory) is rethrown
 * unchanged.
 */
function defaultRun(repo, args) {
  try {
    const stdout = execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout };
  } catch (error) {
    if (typeof error.status !== "number") throw error;
    return { status: error.status, stdout: typeof error.stdout === "string" ? error.stdout : "" };
  }
}

/**
 * The few git queries the range flow needs, behind one seam.
 *
 * `run(args)` defaults to a real `git` invocation in `repo`; a test can pass
 * its own runner and never needs a repository. Only the statuses named at each
 * call site are treated as decisions.
 */
export function createGitReader({ repo = process.cwd(), run } = {}) {
  const execute = (args, tolerated = []) => {
    const { status, stdout } = (run ?? (argv => defaultRun(repo, argv)))(args);
    if (status === 0) return stdout.trim();
    if (tolerated.includes(status)) return null;
    throw new Error(`git ${args.join(" ")} failed with exit status ${status}`);
  };
  return {
    repo,
    /** Resolved sha of a ref, or null when that one ref is absent. */
    resolveRef: ref => execute(["rev-parse", "--verify", "--quiet", ref], [1]),
    /** Resolved commit of a revision, or null when it does not name a commit. */
    resolveCommit: rev => execute(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], [1]),
    /** True/false for ancestry; exit 1 is the answer "no", not a failure. */
    isAncestor: (ancestor, descendant) =>
      execute(["merge-base", "--is-ancestor", ancestor, descendant], [1]) !== null,
    /** Newest ancestor of `rev` older than `window`, or null when there is none. */
    before: (rev, window) => execute(["rev-list", "-1", `--before=${window}`, rev]) || null,
    /** Paths changed between two commits; exits 0 for an empty range too. */
    changedFiles: (base, head) =>
      execute(["diff", "--name-only", `${base}..${head}`]).split("\n").filter(Boolean),
  };
}

/**
 * Read the recorded review head.
 *
 * A missing file is the normal first night. Anything present is held to the
 * full shape, because a state file that cannot be trusted is worse than none:
 * it would silently widen or narrow the reviewed range. Pass `resolveCommit` to
 * also prove the recorded sha still exists in this repository.
 */
export function readState({ statePath, fs = NODE_FS, resolveCommit }) {
  if (!fs.existsSync(statePath)) return { previous: null, reviewedAt: null };
  let raw;
  try {
    raw = fs.readFileSync(statePath, "utf8");
  } catch (error) {
    // Unreadable is not malformed: the operator needs to know which one it is.
    throw new Error(`could not read ${statePath}: ${error.code ?? error.message}`);
  }
  let state;
  try {
    state = JSON.parse(raw);
  } catch {
    throw new Error(`${statePath} is not valid JSON; fix or remove it, then run this again.`);
  }
  const previous = state && typeof state === "object" ? state.reviewed_head : null;
  if (typeof previous !== "string" || !SHA_PATTERN.test(previous)) {
    throw new Error(`${statePath} has no reviewed_head that is a 40-character lowercase hex commit sha.`);
  }
  if (resolveCommit && !resolveCommit(previous)) {
    throw new Error(`${statePath} records reviewed_head ${previous}, which is not a commit in this repository.`);
  }
  return { previous, reviewedAt: typeof state.reviewed_at === "string" ? state.reviewed_at : null };
}

/**
 * Choose the base commit to review from.
 *
 * Ancestry is the only reason to reuse the previous reviewed head: if `main`
 * was rewritten, that head can describe commits that no longer exist, and the
 * time window is the honest answer.
 */
export function selectBase({ git, previous, head, fallbackWindow = FALLBACK_WINDOW }) {
  if (previous && git.isAncestor(previous, head)) {
    return {
      base: previous,
      reason: `previous review head ${previous} is an ancestor of ${head}; reviewing the commits since it`,
    };
  }
  const reason = previous
    ? `previous review head ${previous} is no longer an ancestor of ${head} (history rewritten); using the commit before 24 hours ago as the base`
    : "no previous review recorded; using the commit before 24 hours ago as the base";
  return { base: git.before(head, fallbackWindow) ?? "", reason };
}

/**
 * Turn a base and head into the review decision. `reason` is the base-selection
 * explanation and is carried into range mode unchanged.
 */
export function decideRange({ git, base, head, reason = "" }) {
  if (!base) {
    return { mode: "none", reason: `no commit on ${head} is older than 24 hours; nothing to review`, from: null, to: null, files: 0 };
  }
  if (base === head) {
    return { mode: "none", reason: `base ${base} is already the current head; nothing to review`, from: null, to: null, files: 0 };
  }
  const files = git.changedFiles(base, head);
  if (files.length === 0) {
    return { mode: "none", reason: `the range ${base}..${head} has no changed files; nothing to review`, from: null, to: null, files: 0 };
  }
  return { mode: "range", reason, from: base, to: head, files: files.length };
}

/**
 * Prefer `origin/main` when the checkout has it, so the range covers what was
 * published rather than whatever the local HEAD happens to be; the review
 * runner checks out a single branch, where only HEAD exists.
 */
export function resolveHead(git) {
  const head = git.resolveRef(REMOTE_MAIN_REF) ?? git.resolveCommit("HEAD");
  if (!head) throw new Error("cannot resolve HEAD; is this a repository with at least one commit?");
  return head;
}

export function resolveReviewRange({ git, statePath, fs = NODE_FS }) {
  const head = resolveHead(git);
  const { previous } = readState({ statePath, fs, resolveCommit: sha => git.resolveCommit(sha) });
  const { base, reason } = selectBase({ git, previous, head });
  const decision = decideRange({ git, base, head, reason });
  return { ...decision, head, previous };
}

/**
 * Record the head a finished review covered.
 *
 * The sha does not have to be head: a review can finish while main has moved,
 * and the honest record is what was actually read. It does have to be the
 * recorded commit or newer in this lineage, because re-recording an ancestor
 * would re-review work that the next night already covers. A sha that is not a
 * descendant of the recorded head is allowed through, since a force push leaves
 * no other way to recover, and a recorded head that no longer resolves cannot
 * answer an ordering question.
 */
export function markReviewed({ git, fs = NODE_FS, statePath, sha, now = () => new Date() }) {
  if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) {
    throw new Error("--mark-reviewed needs a 40-character lowercase hex commit sha.");
  }
  if (!git.resolveCommit(sha)) {
    throw new Error(`${sha} is not a commit in this repository.`);
  }
  const { previous } = readState({ statePath, fs });
  if (previous && previous !== sha && git.resolveCommit(previous) && git.isAncestor(sha, previous)) {
    throw new Error(`refusing to mark ${sha}: it is an ancestor of the already-reviewed head ${previous}.`);
  }
  const reviewedAt = now().toISOString();
  // Write beside the target and rename over it, so a failed write cannot leave
  // a half-written state file where a good one used to be.
  mkdirSync(dirname(statePath), { recursive: true });
  const staged = `${statePath}.tmp-${process.pid}`;
  const contents = `${JSON.stringify({ reviewed_head: sha, reviewed_at: reviewedAt })}\n`;
  if (process.platform === "win32") writePrivateFileSync(staged, contents);
  else writeFileSync(staged, contents, { mode: 0o644 });
  renameSync(staged, statePath);
  if (process.platform !== "win32") chmodSync(statePath, 0o644);
  return { reviewedHead: sha, reviewedAt };
}

function formatHuman(result) {
  const lines = [`mode=${result.mode}`];
  if (result.mode === "range") lines.push(`from=${result.from}`, `to=${result.to}`, `files=${result.files}`);
  lines.push(`reason=${result.reason}`);
  return lines;
}

function formatJson(result) {
  return JSON.stringify({
    mode: result.mode,
    reason: result.reason,
    from: result.from,
    to: result.to,
    files: result.files,
    head: result.head,
    previous: result.previous,
  });
}

function parseArgs(argv) {
  const options = { repo: null, statePath: STATE_PATH, json: false, markReviewed: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--repo" || arg === "--state" || arg === "--mark-reviewed") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      if (arg === "--repo") options.repo = value;
      else if (arg === "--state") options.statePath = value;
      else options.markReviewed = value;
      continue;
    }
    throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const git = createGitReader({ repo: options.repo ?? process.cwd() });
    if (options.markReviewed !== null) {
      const { reviewedHead } = markReviewed({ git, statePath: options.statePath, sha: options.markReviewed });
      console.log(`marked=${reviewedHead}`);
    } else {
      const result = resolveReviewRange({ git, statePath: options.statePath });
      const lines = options.json ? [formatJson(result)] : formatHuman(result);
      for (const line of lines) console.log(line);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
