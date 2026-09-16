# Nightly OCR auto-fix

This doc defines the Nightly OCR auto-fix lane. The lane runs outside this
repository as a Codex automation named "Nightly OCR auto-fix". It runs the
nightly review and ships corrections through the gates below.

Both halves of the review loop run on `gpt-5.6-luna` through the operator's
Codex subscription: the detector is the lane's own review, and the fixer is the
same lane. There is no provider API key in that path, which is why the review no
longer runs in GitHub Actions, and a review night costs nothing extra on the
plan. A very large range is still token-heavy even on a generous plan.

## What it watches

The lane runs the review itself, in this order:

1. It resolves its range with `npm run review:range`, which compares
   `origin/main` against the last reviewed head recorded in
   `.opencodereview/last-reviewed.json`.
2. It stops with no model call when that command reports `mode=none`, which is
   what a night with no new commits looks like.
3. It takes the authoritative file set from `ocr delegate preview` and the
   resolved rules from `ocr delegate rule`, using the same exclude list the npm
   scripts use, so exclusions stay the tool's policy rather than a judgement
   call.
4. It reviews those files on `gpt-5.6-luna`, in parallel subagents per file
   group, in a fresh context rather than the context that wrote any fix.
5. Once the review is done, including when it found nothing, it records the
   reviewed head with `npm run review:range -- --mark-reviewed <sha>`.

## Gates that stop it

The lane stops before any edit when its review is partial or unreadable, when
the review holds zero findings, or when a `codex/ocr-fix-<date>` branch already
exists for that night. A stopped run makes no edits and opens no pull
request.

## What it may edit

It edits only what the findings describe. It does not change dependencies or
lockfiles, and it does not touch `.github/workflows`, `wrangler.jsonc`,
`migrations`, secrets, or environment files. It never weakens a test to clear a
finding.

## Verification gate

Before it ships, the lane runs `npm run verify` and a fresh review of its own
diff on `gpt-5.6-luna`. Both must show no critical or high findings. The lane
retries once, then stops and reports.

## Ship path

The lane works on a `codex/ocr-fix-<date>` branch and opens one pull request
against `main`. It squash-merges only after that pull request's Verify run
passes. The first run stops after opening the pull request, so the shape of the
lane can be seen once before it starts merging unattended; every run after that
merges on its own when the gates are green.

## Post-merge deploy watch

After the merge, the lane watches `.github/workflows/deploy.yml`. It
auto-reverts its own merge commit when staging acceptance, production, or the
smoke step fails.

## Reporting

It reports in the Codex task that owns the automation, so the run reaches the
operator without adding a second notification channel; posting the summary to
Slack `#operations` as well is a one-line change to the automation if it is
wanted. It leaves a pull request comment for findings it could not resolve.
Escalations are appended to the gitignored `alibaba-findings.md`. A finding
that recurs after two escalations is marked human-only.

## Caps

One nightly run handles at most 25 findings and 30 changed files, and uses one
branch and one pull request.

## How to disable it

Pause or delete the Codex automation named "Nightly OCR auto-fix". The local
`npm run ocr:preview` and `npm run ocr:review` commands remain available for
ad-hoc use.

## Fallback when this machine was off

`gh workflow run ocr-review.yml --repo sergiogordon/unetwork-uno-dashboard
--ref main -f range=auto` still reviews everything since the last successful
review of the default branch on OpenCode Go `deepseek-flash` in CI. It is the
way to cover a stretch when this machine is off, or to get a second opinion,
and its findings land in the run summary and the `ocr-ci-review-<run_id>`
artifact.
