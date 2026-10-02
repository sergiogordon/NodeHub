import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { assertPrivatePathSync } from "../server/private-file.mjs";
import {
  FALLBACK_WINDOW,
  STATE_PATH,
  createGitReader,
  decideRange,
  markReviewed,
  readState,
  resolveReviewRange,
  selectBase,
} from "./nightly-review-range.mjs";

const SCRIPT = fileURLToPath(new URL("./nightly-review-range.mjs", import.meta.url));
const REPO_HEAD = "1".repeat(40);
const REPO_PREVIOUS = "2".repeat(40);
const OLD_DATE = "2020-01-02T00:00:00Z";
const TEST_FS = { existsSync, readFileSync };

// Fixtures run with the developer's git config, identity, and hooks out of the
// picture, so a test result never depends on the machine it runs on.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function runGit(repo, args, env = {}) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeRepo(context) {
  const repo = mkdtempSync(join(tmpdir(), "nightly-review-range-"));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  runGit(repo, ["init", "-q", "-b", "main", "."]);
  return repo;
}

/** Commit the given files and return the new commit sha. */
function commitFiles(repo, files, message, date) {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  runGit(repo, ["add", ...Object.keys(files)]);
  runGit(repo, ["commit", "-q", "-m", message], date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {});
  return runGit(repo, ["rev-parse", "HEAD"]);
}

function commitFile(repo, path, content, date) {
  return commitFiles(repo, { [path]: content }, `add ${path}`, date);
}

function setOriginMain(repo, sha) {
  runGit(repo, ["update-ref", "refs/remotes/origin/main", sha]);
}

function writeState(repo, sha, { file = STATE_PATH } = {}) {
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ reviewed_head: sha, reviewed_at: "2026-09-01T00:00:00.000Z" })}\n`);
  return path;
}

function runCli(args) {
  // All three streams are pipes, so a failing child's message is asserted on
  // rather than printed into the test runner's own output.
  return execFileSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function runCliFailure(args) {
  try {
    runCli(args);
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${args.join(" ")} to fail`);
}

test("a previous head that is still an ancestor is the base", (context) => {
  const repo = makeRepo(context);
  commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const previous = commitFile(repo, "b.txt", "two\n", OLD_DATE);
  const head = commitFiles(repo, { "a.txt": "one changed\n", "c.txt": "three\n" }, "change a and add c");
  setOriginMain(repo, head);
  const statePath = writeState(repo, previous);

  const result = resolveReviewRange({ git: createGitReader({ repo }), statePath, fs: TEST_FS });

  assert.equal(result.mode, "range");
  assert.equal(result.from, previous);
  assert.equal(result.to, head);
  assert.equal(result.files, 2, "a.txt changed and c.txt was added");
  assert.equal(result.head, head);
  assert.equal(result.previous, previous);
  assert.equal(result.reason, `previous review head ${previous} is an ancestor of ${head}; reviewing the commits since it`);
});

test("a rewritten history falls back to the 24-hour window", (context) => {
  const repo = makeRepo(context);
  const root = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const head = commitFile(repo, "b.txt", "two\n");
  // A sibling of head carrying the same tree: the previous review covered a
  // commit that main no longer descends from.
  const divergent = runGit(
    repo,
    ["commit-tree", runGit(repo, ["rev-parse", `${root}^{tree}`]), "-p", root, "-m", "divergent history"],
    { GIT_AUTHOR_DATE: OLD_DATE, GIT_COMMITTER_DATE: OLD_DATE },
  );
  setOriginMain(repo, head);
  const statePath = writeState(repo, divergent);

  const result = resolveReviewRange({ git: createGitReader({ repo }), statePath, fs: TEST_FS });

  assert.equal(result.mode, "range");
  assert.equal(result.previous, divergent);
  assert.equal(result.from, root, "the fallback base is the newest ancestor older than 24 hours");
  assert.equal(result.to, head);
  assert.equal(result.files, 1);
  assert.equal(
    result.reason,
    `previous review head ${divergent} is no longer an ancestor of ${head} (history rewritten); using the commit before 24 hours ago as the base`,
  );
});

test("no recorded state falls back to the 24-hour window", (context) => {
  const repo = makeRepo(context);
  const root = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const head = commitFile(repo, "b.txt", "two\n");
  setOriginMain(repo, head);

  const result = resolveReviewRange({ git: createGitReader({ repo }), statePath: join(repo, STATE_PATH), fs: TEST_FS });

  assert.equal(result.mode, "range");
  assert.equal(result.previous, null);
  assert.equal(result.from, root);
  assert.equal(result.to, head);
  assert.equal(result.reason, "no previous review recorded; using the commit before 24 hours ago as the base");
});

test("a base that is already head is nothing to review", (context) => {
  const repo = makeRepo(context);
  const head = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  setOriginMain(repo, head);
  const statePath = writeState(repo, head);

  const result = resolveReviewRange({ git: createGitReader({ repo }), statePath, fs: TEST_FS });

  assert.equal(result.mode, "none");
  assert.equal(result.reason, `base ${head} is already the current head; nothing to review`);
  assert.equal(result.from, null);
  assert.equal(result.to, null);
  assert.equal(result.files, 0);
  assert.equal(result.previous, head);

  // The human form of a quiet night is the two lines the lane acts on.
  assert.deepEqual(runCli(["--repo", repo, "--state", statePath]).trim().split("\n"), [
    "mode=none",
    `reason=base ${head} is already the current head; nothing to review`,
  ]);

  // --json is one line with exactly these keys, in this order.
  const stdout = runCli(["--repo", repo, "--state", statePath, "--json"]);
  assert.equal(stdout.trim().split("\n").length, 1);
  const parsed = JSON.parse(stdout);
  assert.deepEqual(Object.keys(parsed), ["mode", "reason", "from", "to", "files", "head", "previous"]);
  assert.equal(parsed.mode, "none");
  assert.equal(parsed.from, null);
  assert.equal(parsed.to, null);
  assert.equal(parsed.files, 0);
  assert.equal(parsed.head, head);
  assert.equal(parsed.previous, head);
});

test("a range with no changed files is nothing to review", (context) => {
  const repo = makeRepo(context);
  const previous = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  runGit(repo, ["commit", "-q", "--allow-empty", "-m", "empty commit"]);
  const head = runGit(repo, ["rev-parse", "HEAD"]);
  setOriginMain(repo, head);
  const statePath = writeState(repo, previous);

  const result = resolveReviewRange({ git: createGitReader({ repo }), statePath, fs: TEST_FS });

  assert.equal(result.mode, "none");
  assert.equal(result.reason, `the range ${previous}..${head} has no changed files; nothing to review`);
  assert.equal(result.files, 0);
});

test("a git failure is a hard error, not a quiet night", (context) => {
  // Not a repository at all: the optional ref is absent for a different reason
  // than "no origin/main here", and that must not read as nothing to review.
  const notARepo = mkdtempSync(join(tmpdir(), "nightly-review-range-notrepo-"));
  context.after(() => rmSync(notARepo, { recursive: true, force: true }));
  const outside = runCliFailure(["--repo", notARepo]);
  assert.notEqual(outside.status, 0);
  assert.ok(String(outside.stderr).trim().length > 0, "the reason belongs on stderr");
  assert.ok(!String(outside.stdout ?? "").includes("mode="));

  // A repository with no commits cannot answer "what is head" either.
  const empty = makeRepo(context);
  const unborn = runCliFailure(["--repo", empty]);
  assert.notEqual(unborn.status, 0);
  assert.match(String(unborn.stderr), /HEAD/);
  assert.ok(!String(unborn.stdout ?? "").includes("mode="));
});

test("a malformed or unreadable state file is a hard error", (context) => {
  const repo = makeRepo(context);
  const root = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const head = commitFile(repo, "b.txt", "two\n");
  setOriginMain(repo, head);

  const cases = [
    { name: "invalid JSON", write: path => writeFileSync(path, "{not json") },
    { name: "uppercase sha", write: path => writeFileSync(path, JSON.stringify({ reviewed_head: root.toUpperCase() })) },
    { name: "short sha", write: path => writeFileSync(path, JSON.stringify({ reviewed_head: "abc123" })) },
    { name: "sha that does not resolve", write: path => writeFileSync(path, JSON.stringify({ reviewed_head: "0".repeat(40) })) },
    { name: "state path is a directory", write: path => mkdirSync(path, { recursive: true }) },
  ];

  for (const item of cases) {
    const statePath = join(repo, "state-under-test.json");
    rmSync(statePath, { recursive: true, force: true });
    item.write(statePath);
    const error = runCliFailure(["--repo", repo, "--state", statePath]);
    assert.notEqual(error.status, 0, `${item.name} must not produce a decision`);
    assert.ok(String(error.stderr).trim().length > 0, `${item.name} needs an explanation`);
    assert.ok(!String(error.stdout ?? "").includes("mode="), `${item.name} must not print a mode`);
  }

  // The pure reader reports the same two failures without a child process.
  const malformed = join(repo, "malformed.json");
  writeFileSync(malformed, "not json at all");
  assert.throws(() => readState({ statePath: malformed, fs: TEST_FS }), /not valid JSON/);
  const unresolved = join(repo, "unresolved.json");
  writeFileSync(unresolved, JSON.stringify({ reviewed_head: "0".repeat(40) }));
  assert.throws(
    () => readState({ statePath: unresolved, fs: TEST_FS, resolveCommit: () => null }),
    /is not a commit in this repository/,
  );
});

test("--mark-reviewed writes state that a later run reads back", (context) => {
  const repo = makeRepo(context);
  const first = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const head = commitFile(repo, "b.txt", "two\n");
  setOriginMain(repo, head);
  const statePath = join(repo, STATE_PATH);

  const stdout = runCli(["--repo", repo, "--state", statePath, "--mark-reviewed", first]);
  assert.equal(stdout.trim(), `marked=${first}`);

  const state = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(state.reviewed_head, first);
  assert.match(state.reviewed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  if (process.platform === "win32") assertPrivatePathSync(statePath);
  else assert.equal(statSync(statePath).mode & 0o777, 0o644);
  assert.deepEqual(readdirSync(dirname(statePath)), ["last-reviewed.json"], "the staging file must not linger");

  const parsed = JSON.parse(runCli(["--repo", repo, "--state", statePath, "--json"]));
  assert.deepEqual(Object.keys(parsed), ["mode", "reason", "from", "to", "files", "head", "previous"]);
  assert.equal(parsed.previous, first);
  assert.equal(parsed.mode, "range");
  assert.equal(parsed.from, first);
  assert.equal(parsed.to, head);
  assert.equal(parsed.files, 1);
  assert.equal(parsed.head, head);

  // The timestamp is injected, so an operator-side run is reproducible on demand.
  const fixed = join(repo, "fixed.json");
  const { reviewedAt } = markReviewed({
    git: createGitReader({ repo }),
    statePath: fixed,
    sha: head,
    now: () => new Date("2026-09-16T06:00:00.000Z"),
  });
  assert.equal(reviewedAt, "2026-09-16T06:00:00.000Z");
  assert.equal(JSON.parse(readFileSync(fixed, "utf8")).reviewed_head, head);
});

test("--mark-reviewed refuses a malformed sha and a rewind", (context) => {
  const repo = makeRepo(context);
  const first = commitFile(repo, "a.txt", "one\n", OLD_DATE);
  const head = commitFile(repo, "b.txt", "two\n");
  setOriginMain(repo, head);
  const statePath = join(repo, STATE_PATH);
  const git = createGitReader({ repo });

  assert.throws(() => markReviewed({ git, statePath, sha: "abc123" }), /40-character lowercase hex/);
  assert.throws(() => markReviewed({ git, statePath, sha: first.toUpperCase() }), /40-character lowercase hex/);
  assert.throws(() => markReviewed({ git, statePath, sha: "0".repeat(40) }), /is not a commit in this repository/);

  assert.equal(markReviewed({ git, statePath, sha: head }).reviewedHead, head);
  assert.equal(markReviewed({ git, statePath, sha: head }).reviewedHead, head, "re-marking the same sha is allowed");
  assert.throws(
    () => markReviewed({ git, statePath, sha: first }),
    new RegExp(`is an ancestor of the already-reviewed head ${head}`),
  );
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).reviewed_head, head, "a refused mark must not write");

  // The same refusals reach the operator as a non-zero exit.
  const error = runCliFailure(["--repo", repo, "--state", statePath, "--mark-reviewed", first]);
  assert.notEqual(error.status, 0);
  assert.ok(String(error.stderr).includes(first));
  assert.ok(String(error.stderr).includes(head));
  assert.ok(!String(error.stdout ?? "").includes("marked="));

  // A force-pushed main leaves the recorded head off the new lineage, and that
  // divergence is the recovery path rather than a rewind.
  const divergent = runGit(
    repo,
    ["commit-tree", runGit(repo, ["rev-parse", `${first}^{tree}`]), "-p", first, "-m", "divergent history"],
    { GIT_AUTHOR_DATE: OLD_DATE, GIT_COMMITTER_DATE: OLD_DATE },
  );
  assert.equal(markReviewed({ git, statePath, sha: divergent }).reviewedHead, divergent);
});

test("the reader tolerates only the exit statuses it names", () => {
  const answers = {
    "rev-parse --verify --quiet refs/remotes/origin/main": { status: 1, stdout: "" },
    [`rev-parse --verify --quiet HEAD^{commit}`]: { status: 0, stdout: `${REPO_HEAD}\n` },
    "merge-base --is-ancestor a b": { status: 1, stdout: "" },
    "rev-list -1 --before=24 hours ago HEAD": { status: 0, stdout: "" },
  };
  const asked = [];
  const git = createGitReader({
    run: args => {
      asked.push(args.join(" "));
      const answer = answers[args.join(" ")];
      if (!answer) throw new Error(`unexpected git call: ${args.join(" ")}`);
      return answer;
    },
  });

  assert.equal(git.resolveRef("refs/remotes/origin/main"), null, "an absent optional ref is a decision");
  assert.equal(git.resolveCommit("HEAD"), REPO_HEAD, "stdout is trimmed");
  assert.equal(git.isAncestor("a", "b"), false, "exit 1 is the answer no");
  assert.equal(git.before("HEAD", FALLBACK_WINDOW), null, "empty rev-list output is no base");

  // Anything else, including a missing directory, is a failure.
  assert.throws(
    () => createGitReader({ run: () => ({ status: 128, stdout: "" }) }).resolveCommit("HEAD"),
    /rev-parse --verify --quiet HEAD\^\{commit\} failed with exit status 128/,
  );
  assert.equal(asked.length, 4);
});

test("the decision helpers take a plain fake reader", () => {
  const changed = ["src/a.ts", "src/b.ts"];
  const rewritten = selectBase({
    git: { isAncestor: () => false, before: () => REPO_PREVIOUS },
    previous: REPO_PREVIOUS,
    head: REPO_HEAD,
  });
  assert.equal(rewritten.base, REPO_PREVIOUS);
  assert.match(rewritten.reason, /history rewritten/);

  // The base explanation is what the range result reports.
  assert.deepEqual(decideRange({ git: { changedFiles: () => changed }, base: rewritten.base, head: REPO_HEAD, reason: rewritten.reason }), {
    mode: "range",
    reason: rewritten.reason,
    from: REPO_PREVIOUS,
    to: REPO_HEAD,
    files: 2,
  });
  assert.match(decideRange({ git: { changedFiles: () => [] }, base: REPO_PREVIOUS, head: REPO_HEAD }).reason, /no changed files/);

  // An empty fallback base short-circuits before any diff is asked for.
  const empty = selectBase({ git: { isAncestor: () => false, before: () => null }, previous: null, head: REPO_HEAD });
  assert.equal(empty.base, "");
  assert.equal(empty.reason, "no previous review recorded; using the commit before 24 hours ago as the base");
  assert.deepEqual(decideRange({ git: { changedFiles: () => assert.fail("no diff belongs on an empty base") }, base: empty.base, head: REPO_HEAD }), {
    mode: "none",
    reason: `no commit on ${REPO_HEAD} is older than 24 hours; nothing to review`,
    from: null,
    to: null,
    files: 0,
  });

  // A git failure inside the injected reader is not swallowed into a decision.
  assert.throws(
    () => selectBase({ git: { isAncestor: () => { throw new Error("git boom"); }, before: () => null }, previous: REPO_PREVIOUS, head: REPO_HEAD }),
    /git boom/,
  );
});
