import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// An Actions success, a model review, a dispatch or a repository variable is
// never human acceptance. Require GitHub's recorded environment approval with
// the exact beta commit and artifact digest in Sergio's own approval comment.
export function assertHumanBetaAcceptance(reviews, { sha, digest, reviewer = "sergiogordon" } = {}) {
  assert.match(sha ?? "", /^[a-f0-9]{40}$/);
  assert.match(digest ?? "", /^[a-f0-9]{64}$/);
  const comment = `accept-beta ${sha} ${digest}`;
  assert.ok(Array.isArray(reviews) && reviews.some(review => review.state === "approved"
    && review.user?.login === reviewer && review.user?.type === "User"
    && review.environments?.some(environment => environment.name === "production")
    && review.comment?.trim() === comment), "EXPLICIT_HUMAN_BETA_ACCEPTANCE_REQUIRED");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.NODEHUB_PRODUCTION_PROMOTION_ENABLED, "true", "PRODUCTION_PROMOTION_NOT_ENABLED");
  assert.equal(process.env.GITHUB_REF, "refs/heads/main", "PRODUCTION_MAIN_ONLY");
  const repository = process.env.GITHUB_REPOSITORY;
  const run = process.env.GITHUB_RUN_ID;
  assert.match(repository ?? "", /^[\w.-]+\/[\w.-]+$/);
  assert.match(run ?? "", /^\d+$/);
  const response = await fetch(`https://api.github.com/repos/${repository}/actions/runs/${run}/approvals`, {
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200, "PRODUCTION_APPROVAL_HISTORY_UNAVAILABLE");
  assertHumanBetaAcceptance(await response.json(), { sha: process.env.GITHUB_SHA, digest: process.env.RELEASE_DIGEST });
  console.log(`Human beta acceptance verified for ${process.env.GITHUB_SHA} ${process.env.RELEASE_DIGEST}`);
}
