# Settings, privacy and private beta integration

Based on verified production main `bfd9384a1af34e889ac8d1ab08809a92ac6ad092`,
tree `bf572b427b9e926381bf818a137f51e8933144d2`. Each supplied remote PR tree
matched its clean local reviewed checkout before integration:

| PR | Remote head | Reviewed tree |
| --- | --- | --- |
| 68 Settings | `2e15e6676ba495fb9b8a9e7d312f7b0bffb360c7` | `3cd19deca78dbbc6b36583cd31f3da7a832c1bf3` |
| 69 beta, revised | `5e08c479e44fd69f050acce19da076c04dd43cb9` | `ab218b9292b1a2094adf5864f22526d94ac20635` |
| 70 account acceptance | `910b7cc7e3318f54d5565624c03ca1eeeeb1ac7e` | `119eb6ae60f6479492496a92adf4630abe526d7a` |

The six Settings pages sit inside the account/session-scoped acceptance wrapper.
Privacy choices keeps accepted workspace children mounted. Knowledge and guide
metadata refresh preserves unsaved edits and Settings dirty/pending hooks.
The shared production-config assertion retains both tenant approval and cap checks.

The added release uploader replaces existing-Worker plain deploy with locked
Wrangler `versions upload`, verifies sealed bytes/generated configuration and
required secret names, and returns an unpromoted exact UUID. Workflow traffic
promotion uses only that UUID. Beta configuration inputs persist to both config
generation and upload verification; blank optional repository variables use safe
defaults. Production source configuration is deeply identical to the baseline.

## Combined evidence

- Lint, TypeScript/build passed. 1,505 backend tests and final 138 script tests
  passed with no failures/skips; drafting-provider and account-settings checks
  used synthetic transports. All 12 beta Worker/SQLite tests passed.
- Contracts, secret/client artifact audits passed. Read-only public bundle audit
  scanned 85 assets with no failed fetch or missing contract; both public canaries
  returned schema-valid 200. No authenticated upstream write or provider inference
  was performed by these audits.
- 18 combined Settings flows and 56 layouts passed, including explicit initial
  terms acceptance without Google, dirty-draft preservation while opening/closing
  Privacy choices, route focus/scroll, stale saves, revoked sessions, all six pages
  in both themes and 375/768/1280/1440 widths.
- Five privacy flows and four disclosure layouts passed with zero browser errors
  and zero external requests. Tests used a separate headless browser and synthetic
  wallet/provider/SQLite state; user tabs and drafts were untouched.
- Actionlint passed. Locked production version-upload dry-run passed; both generated
  unbundled beta/production shapes are checked against the same sealed bundle/assets.
- Independent re-review approved the code after catching and verifying the beta
  variable handoff fix; 18 targeted negatives passed. The active beta schema
  instruction was corrected from 0024 to 0025 as requested by the reviewer.

The isolated Mac evidence directory contains logs and rendered screenshots;
individual PRs retain their published evidence. This combined pass did not merge,
deploy, apply a remote migration, alter IP/WAF/cache policy, send a customer reply,
upload private sources or make paid provider calls.

## Release handoff

Follow [local-beta-release.md](local-beta-release.md) for the smallest authorized
Mac lane and [beta-release.md](beta-release.md) for exact external denial policy.
Existing staging resources are optional audited reuse; new resources, persistent
runners and new API grants are not automatically required.

Exact action-time network addresses and deployed resource/version inventory are
kept only in the release owner's local operator worksheet. Repository runbooks use
clearly labeled placeholders. Reobserve Mac/browser egress immediately before the
scoped policy approval. No external policy change has been made.

0025 must be applied and recovered in beta first; no acceptance backfill is allowed.
Production stays on `<KNOWN_PRODUCTION_VERSION>` until real beta
checks and Sergio's own acceptance of the exact source SHA/manifest digest pass.
Rolling back to pre-consent code requires disabling Google dispatch first.

Actions verification has not executed successfully because of the supplied minutes
exhaustion. Fresh branch metadata reported main unprotected with no required status
contexts; connector administrative reads were restricted. Recheck actual protections
at merge time. No status/check or protected-environment approval has been fabricated.

The earlier beta PR contained operator IPs and resource inventory. This combined
proposed tree removes those values from runbooks and makes preview inventory and
reused database identification runtime inputs. It does not rewrite earlier history;
old commit content can remain accessible and needs operator awareness.

The reduced-data revision passed lint/actionlint, all 139 script tests, the scoped
production-config regression and all 12 beta Worker/SQLite tests. Independent
re-review approved the sanitized code/runbooks after 21 targeted tests passed.
The current-preview regression starts with operator inventory that lacks the newly
uploaded version and proves exact preview assembly without discarding aliases.
Personal IPs, account/database IDs and deployed preview inventory were absent from
all newly added lines in the proposed baseline-to-integration diff.
