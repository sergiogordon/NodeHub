# Nightly OCR auto-fix

This doc defines the Nightly OCR auto-fix lane. The lane runs outside this
repository as a Codex automation named "Nightly OCR auto-fix". It reads the
nightly review report and ships corrections through the gates below.

Both halves of the review loop run on OpenCode Go with `deepseek-v4.1-flash`:
the detector is the `ocr-review.yml` workflow
(`--provider opencode-go --model deepseek-flash`), and the fixer is a Codex
task that inherits the model selected for the task that owns the automation.
A fix run costs roughly $0.2-1 at Go rates, because almost all of its input is
billed as cached reads.

## What it watches

The lane fires the review itself: it dispatches
`.github/workflows/ocr-review.yml` with `range=auto`, waits for that run, and
then works the report from that run's `ocr-ci-review-<run_id>` artifact.
Because the base is resolved at run time, a lane that fires late still reviews
everything the missed nights would have.

GitHub's scheduler dropped the scheduled event, which is why the trigger lives
in the automation instead of a `schedule:` block. The workflow keeps its `auto`
resolution so a fallback cron can be re-added as a one-line change.

## Gates that stop it

The lane stops before any edit when the report is partial or not reviewed, when
the report holds zero findings, or when a `codex/ocr-fix-<run_id>` branch
already exists for that run. A stopped run makes no edits and opens no pull
request.

## What it may edit

It edits only what the findings describe. It does not change dependencies or
lockfiles, and it does not touch `.github/workflows`, `wrangler.jsonc`,
`migrations`, secrets, or environment files. It never weakens a test to clear a
finding.

## Verification gate

Before it ships, the lane runs `npm run verify` and an OCR review of its own
diff. Both must show no critical or high findings. The lane retries once, then
stops and reports.

## Ship path

The lane works on a `codex/ocr-fix-<run_id>` branch and opens one pull request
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
