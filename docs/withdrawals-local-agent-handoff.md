# NodeHub withdrawals: local-agent execution handoff

Updated 2026-10-04. Goal: let NodeHub users prepare and eventually withdraw rewards using officially supported methods, with an optional named crypto destination book. Complete read-only upstream investigation, safe local implementation, focused validation and code review. Financial confirmation must stay owner-controlled. This draft is **not ready to merge**.

Local continuation on 2026-10-04 completed direct Comet form inspection, independent foundation review, a reviewed timestamp-crash fix and fresh local verification. See [the sanitized continuation receipt](withdrawals-local-continuation.md) for evidence, executed checks and unresolved contract gates. Older review-outstanding statements below describe the original checkpoint; live-integration review still remains outstanding.

## 1. Start from the saved work, with one writer

| Item | Value |
| --- | --- |
| Repository | `https://github.com/sergiogordon/unetwork-uno-dashboard` |
| Feature branch | `codex/nodehub-withdrawals-local-20261004` |
| Verified starting main | `072d17efa426de2de72962aceab39f2e162be71c` |
| Foundation | `3ac43433270ee87317d92e4cdb6f4ee9761d61c2` |
| Latest tested local implementation checkpoint | `7f549263186288935696fef4391f42f91d05b75e` |
| Current delivery SHA | Read the draft PR head and remote branch; publication packages the unchanged implementation and documentation from the verified base |
| Production target | Cloudflare Worker at `https://manage.unetworknodes.io` |

Read global/ancestor/repository/nested `AGENTS.md` and relevant current skills before changes. Follow the approved fallback to existing NodeHub components/design tokens if the frontend skill is unavailable. Preserve all required guards. Inspect worktrees and active withdrawal tasks first; reuse the existing feature branch or isolate it in your authorized workspace. Preserve dirty work. Stop if another withdrawal implementation writer is active. Do not start a second writer or overwrite unrelated messaging work.

Fetch the repository normally through its authorized connection; inspect `git status`, branch, remote URL and current `main` before editing. Verify the remote feature-branch SHA equals the draft PR head. The tested local checkpoint is preserved locally; publication uses a clean commit from the verified base, so do not require that local hash to be a remote ancestor or try to fetch private local checkpoint objects. If main moved, record that fact and assess the actual diff; resolve base conflicts in the feature branch without silently replacing the saved implementation. Do not force-push or merge main as a way to publish.

## 2. What exists and what is only synthetic

Read the [implementation receipt](withdrawals-local-plan.md) and these entry points:

| Files | Purpose |
| --- | --- |
| `src/lib/navigation.ts`, `src/App.tsx`, `src/components/dashboard-shell.tsx` | Withdrawals navigation and lazy route |
| `src/components/withdrawals-workspace.tsx` and `.css` | Balance/draft, saved destinations, observed options, history and unsupported/error states |
| `src/lib/withdrawals.ts` | Same-origin client and exact micro-unit draft arithmetic |
| `src/lib/withdrawal-observations.ts` | Display-only inspection snapshot; never authoritative capability data |
| `server/withdrawal-destinations.mjs` | Scoped opt-in/add/rename contracts and unsupported provider |
| `server/storage/withdrawal-destination-store.mjs` | Encrypted record identity, fresh reads, CAS and preference-command replay |
| `server/bff.mjs`, `server/route-registry.mjs` | Auth/origin boundary, loopback fixture injection, disabled upstream payout routes |
| `docs/withdrawal-destination-schema.sql` | Inert schema draft; not an activated migration |
| `server/withdrawal-destinations.test.mjs`, `scripts/withdrawals-browser-check.mjs` | Focused security/SQL integration and actual BFF/Vite/browser synthetic journey |

The page shows provider-reported reward balance separately from eligibility. Exact draft arithmetic currently uses the existing six-decimal reward micro-unit representation; this does not verify provider payout precision. **Use balance** does not establish upstream Max semantics. Fees and net receive remain **Not quoted**. There is no live quote, OTP, payout submission or generated live receipt.

Saved preferences work only in the explicit loopback synthetic fixture. Opt-in is required; add keeps method/asset/network/public-address/memo together; rename changes only the label; reuse selects that immutable tuple. Labels and destination data are encrypted, with tenant/user/revision bound as authenticated data. Writes await durable CAS; stale revisions and changed-command replays fail. A lost response is unconfirmed and requires authoritative refresh. The memory fixture and D1 adapter are not production storage wiring.

The preference store remembers the last command and protects revisions. Do **not** reuse it as a financial attempt journal or claim that it establishes provider transaction idempotency. All live provider capabilities and real destination storage stay disabled until the contracts and release requirements below are satisfied.

## 3. Evidence already supplied, dated and qualified

User-reported signed-in UI snapshot supplied **2026-10-04** from `https://manage.unetwork.io/withdrawals/allocation`:

| Visible option | Assets/currencies |
| --- | --- |
| Ethereum | ETH, USDT, USDC, SHIB |
| Binance Chain | BNB, USDT |
| Solana | SOL |
| Ripple XRP | XRP |
| Cardano | ADA |
| Bank transfer | Advertised USD, EUR, GBP |
| PayPal | Temporarily unavailable in the inspected screen |

The screen displayed **1 UPS = 1 USD** and crypto **Max**. Fees and fixed min/max/daily limits were not displayed. No destination was saved and no withdrawal was submitted. These are human UI observations, not independently verified API contracts or permanent account eligibility. Do not infer zero fees, unlimited payouts, a fixed crypto conversion, network IDs or memo rules. Keep provider/runtime capabilities authoritative.

## 4. Supported LOCAL Computer Use preflight

A direct local desktop task successfully inspected signed-in Comet with Computer Use. Some delegated task sessions did not expose usable supported controls. That does not establish that this PC or Comet is unavailable. Start the **new LOCAL task** by inspecting its own current tool catalog and Computer Use/Browser skill instructions.

1. Prefer the existing signed-in Comet session. Read the installed Computer Use skill and its guidance/API/confirmation files. Verify a supported persistent JavaScript tool is callable before assuming runtime access.
2. Where the current skill prescribes `node_repl`, initialize `@oai/sky` there, then call the documented app/window listing API. Select exactly one returned Comet window; do not fabricate handles. Observe, perform one authorized action, and re-observe. Use current accessibility indexes/screenshot IDs only.
3. If an authorized Browser Use route exists and explicitly supports the requested browser, follow that route's current setup and capabilities. Do not replace signed-in Comet with a clean Playwright browser or assume a Chrome-only extension covers Comet.
4. For timeout, reset or stale-window recovery, follow the installed skill's exact bounded procedure. If tools are absent or initialization fails, report the failing step and error, complete independent local work, and request a supported runtime attachment. Do not default to asking for screenshots or repeating unsupported initialization indefinitely.
5. Do not use obsolete Python helpers, direct PowerShell UI Automation, custom native-host protocols, helper-executable launches, hidden CDP/profile access, or credential/cookie/session export as workarounds. Do not install software/extensions, change security settings or grant persistent access under this task.

The applicable skill's current instructions take priority over this summary. For the documented Windows route, the initial cell is:

```js
if (!globalThis.sky) {
  const { sky } = await import("@oai/sky");
  globalThis.sky = sky;
}
```

Run that only in the supported persistent JavaScript session. Do not execute it through a custom shell-created UI bridge.

## 5. Read-only investigation and the evidence ledger

Inspect the already signed-in withdrawal page. Use only observed UI navigation and clearly non-submitting selections. Choose each displayed chain/asset to reveal field labels, required/optional indicators, disabled states and inline guidance. Inspect bank transfer field structure without entering real bank details. Record PayPal's current availability/reason. Do not save a real destination or submit forms to discover errors.

Read visible precision, fee/min/max/daily-limit and Max guidance. A separate preview may be inspected only if its documented behavior is read-only and it requires no sensitive destination/bank input. If its behavior is ambiguous or validation blocks it, record the exact blocker and stop before the action. Do not infer the confirmation sequence by clicking a button that may submit or request an OTP. Inspect existing history/status/receipt labels without exporting account records.

For each fact, record the date, source URL or official document, observed labels, scope and confidence: **direct UI observation**, **official documented contract**, **synthetic test**, or **unknown**. Remove private balances, complete addresses, account identifiers, bank details, OTPs and credentials from repository evidence, screenshots and logs. Obtain canonical IDs from an official schema or a supported authorized interface that exposes the actual form values; a human chain label alone is insufficient.

Do not invent endpoints from naming patterns or old docs. Do not replay captured requests, probe private APIs, scrape session tokens, inspect auth headers/storage, or extract API keys. Use official provider documentation or separately authorized current app/server contract evidence. If that evidence is unavailable, document the missing contract and leave its capability disabled. UI inspection alone cannot establish backend idempotency or settlement guarantees.

| Contract required | Exact questions to resolve |
| --- | --- |
| Capabilities/eligibility | Canonical method, chain/network and asset/token IDs; availability/reasons; account/region/KYC restrictions; feature changes within a session |
| Destination | Exact required fields; accepted public-address variants/checksum; asset/network compatibility; required/optional memo/tag; normalization; provider validation errors; ownership policy |
| Bank | Provider, beneficiary/account/routing/IBAN fields, supported regions/currencies and validation; never invent a form from advertised currency labels |
| Balance/amount | Withdrawable versus reserved balance; UPS denomination; input/output decimals; rounding; Max semantics; min/max/daily limits and fee denomination |
| Quote | Read-only method/schema; quote ID; binding to tenant/user/method/network/asset/amount/destination; fee/rate/net fields; expiry/server time; refresh/invalidation; errors and eligibility changes |
| Confirmation | Exact owner review/OTP order, challenge purpose/expiry, binding to the reviewed quote and destination; cancellation/session-revocation behavior |
| Submission/recovery | Authorized server transport; provider idempotency key scope/retention; same-key retries; duplicate behavior; durable attempt identity; authoritative lookup after an uncertain response |
| History/receipt | Stable transaction/receipt IDs; status meanings/transitions; timestamps/units/fees; pagination; pending/failed/settled lookup; receipt availability |

## 6. Phased implementation with stop conditions

1. **Contracts first.** Update sanitized evidence and a typed provider contract only for facts actually established. Keep UI observations separate from runtime capability responses. Never turn the display snapshot into an allowlist. Preserve the unsupported adapter for missing contracts.
2. **Read-only capabilities and quotes.** Implement verified reads behind existing BFF auth/host/origin boundaries. Derive tenant/user identity from the session. Use exact integer minor units or verified decimal strings. Show balance, gross, fee, conversion and net separately. Bind a quote to all reviewed inputs and identity; invalidate it on edits, destination/method/network change, session change or expiry. Reject stale quotes server-side. Unknown pricing stays unknown.
3. **Method fields and validation.** Render only fields required by authoritative method metadata. Keep chain, asset and memo together. Implement the verified public-address/checksum/memo rules on the server and appropriate immediate UI feedback. A valid syntax never proves ownership, eligibility or provider acceptance. Never ask for private keys/recovery phrases. Bank and PayPal remain unsupported where their contracts are incomplete.
4. **Address book preparation.** Extend the encrypted scoped store without weakening opt-in, origin, bounded labels/counts, immutable destination identity, fresh reads, CAS or durable-write-before-success. Confirm how session identity and account authorization behave in the real deployment. Define retention, revocation/deletion and key lifecycle. Prepare an additive reviewed migration when appropriate; do not activate it or wire live saves without explicit approval. Never store bank details in the crypto book by assumption.
5. **Owner confirmation and attempt model.** Build local synthetic review/OTP/submit transitions only after the contract is known. Enforce one in-flight attempt, a durable bound attempt/idempotency key, and explicit prepared/pending/confirmed/failed/uncertain states. A timeout is not success or failure. Reconcile an uncertain attempt against authoritative provider status before permitting another attempt; never retry it with a new key. Financial transport remains disabled until both contract and release requirements are met. Actual OTP/signing/final financial confirmation belongs to the owner.
6. **History/receipt.** Reuse existing reads and verified status/receipt contracts. Show honest unavailable, partial and unknown states. Do not synthesize a live transaction ID, invoice, explorer link or settlement claim from a local mock.

For every diagnostic iteration, state the hypothesis, run the smallest representative check, record the outcome, then change the implementation only if the evidence warrants it. When a contract is missing, complete the independent safe foundation and list the exact blocker; do not remove a guard to make the page appear functional.

## 7. E2E/integration-first validation

Read `AGENTS.md` test discipline. Prefer the existing actual BFF/Vite/browser flow and existing security/storage boundary tests. No arbitrary unit-test, parser, grammar or permutation expansion. Add a focused declaration only for a concrete user-visible, security or financial regression the existing flows cannot prove; explain the gap before adding it.

Prior results belong to implementation commit `7f549263186288935696fef4391f42f91d05b75e`: full `npm run verify`, the six-group local withdrawal E2E at 375/768/1280/1440, and the earlier existing messaging browser checks after shared-shell/BFF changes. This handoff packaging is documentation-only; it does not claim a fresh full app-suite result. Three justified integration declarations and one focused browser harness exist already; the snapshot continuation added no new declarations. See the [receipt](withdrawals-local-plan.md#prior-validation-tied-to-implementation-revisions).

Use repository Node 24 and normal dependency setup. The existing withdrawal fixture commands are:

```text
npm ci
node --test server/withdrawal-destinations.test.mjs
node scripts/withdrawals-browser-check.mjs --serve
node scripts/withdrawals-browser-check.mjs
npm run verify
```

Run the server and browser command in separate sessions; the server records its loopback URL under `artifacts/withdrawals/`. The browser harness requires installed Playwright and Chrome; `PLAYWRIGHT_MODULE` and `PLAYWRIGHT_CHANNEL` are supported selectors. Use approved existing tooling; do not silently install a browser or connect it to user profiles. If your Node version needs SQLite/type-stripping flags, use documented flags for that version and record them. Stop the fixture server when done.

After runtime changes, run affected focused checks and the mandatory pipeline, including security/contract guards. Repeat only for a change, failed check or unresolved concern. Do not repeat the messaging browser suite unless shared routing/BFF/messaging behavior changed. Do not skip mandatory guards to reduce cost. The public canary in `npm run verify` is anonymous KYC/bridge validation, not payout validation.

Extend the representative flow as functionality is implemented: opt-in/add/rename/reuse; exact amount/fees/net; wrong network and missing memo; capability/eligibility changes; unavailable bank/PayPal; invalid/stale quotes; delayed/out-of-order responses; refresh or interruption during a save/preview; repeated clicks; provider rejection; failure before/after durable commit; lost response; same-key replay; cross-user/tenant isolation; session expiry/revocation; pending/failed/unknown history and receipt reconciliation. Exercise dangerous states through synthetic fixtures, never real financial actions.

Inspect 375/768/1280/1440 layouts, light/dark themes, long labels/addresses, internal table overflow, keyboard-only navigation, labels/errors, dialog focus/return/Escape behavior, focus visibility, screen-reader status announcements and reduced motion. Check that expired sessions remove authenticated destination content. Save only synthetic, sanitized visual evidence.

Report tests **added** separately from suites **executed**, each run's tested SHA and fixture/live scope, rerun reasons and unavailable checks. Passing local synthetic flows does not demonstrate live payouts.

## 8. Code review, CI and release gates

Author static review of the included foundation covered auth/origin/fixture gating, encrypted owner/revision identity, CAS/uncertain saves, immutable rename, session clearing and observation/capability separation. Independent code/security review is still outstanding. Treat the following as mandatory review areas before live integration: canonical validators, quote ownership/expiry, authenticated provider transport, real session/store behavior, financial idempotency and receipt reconciliation, bank-data handling and schema/key lifecycle. The saved-preference replay guard is not a reviewed payout retry protocol.

Obtain an actual reviewer or explicitly report review outstanding. Record actionable findings against files and severity, resolve them on the feature branch, rerun affected checks, and re-review changed areas. Do not label the PR ready-to-merge merely because mocks or CI pass. Follow repository review instructions; do not automatically dispatch optional paid OCR/full scans or add workflows. No optional CI is authorized merely to produce a green badge.

For each published candidate, verify the remote feature-branch SHA equals the intended local commit, then inspect the PR's actual head, draft state and CI. Require checks for the exact candidate, not an earlier green commit. The current `Verify` workflow runs on normal PR events and may test a synthetic merge revision; if so, record that tested SHA and its current head/base ancestry rather than calling it a direct head test. A missing/pending/skipped run is not a pass. Recheck after any later candidate or base change as required for release; avoid polling/repeating suites without a reason.

Before release, obtain explicit approval for the concrete reviewed migration activation/live storage wiring and for merge/deployment. A push to `main` triggers Cloudflare deployment, so **merging is a release action**. Do not merge, push main, dispatch deployment or apply local/remote D1 migrations under this handoff. Staging/production activation and any owner-operated financial acceptance must be separately authorized, with rollback and monitoring specified. Preserve disabled capabilities until all relevant contracts, review, checks and approvals are satisfied.

## 9. Copy-paste LOCAL task starter

```text
Continue NodeHub withdrawals in sergiogordon/unetwork-uno-dashboard on
codex/nodehub-withdrawals-local-20261004. Read AGENTS.md and
docs/withdrawals-local-agent-handoff.md in full. Fetch the draft PR branch,
verify its actual remote head SHA, inspect worktrees, preserve existing
changes and keep one writer. The receipt records the tested local checkpoint;
use the published PR head as the continuation revision.

This is a LOCAL desktop task: inspect your own supported Computer Use tools
and current skill first, then use the already signed-in Comet withdrawal page
read-only. Direct desktop inspection previously worked; do not inherit a
delegated session's tooling failure or use an unsupported workaround. Record
sanitized observed facts and unknowns, and verify official provider contracts
without guessing endpoints or extracting credentials. Follow the handoff's
phased implementation, synthetic E2E/integration-first tests, required guards,
responsive/accessibility QA and code review. Resolve review findings and
report tested SHAs, tests added versus run, exact blockers and release needs.

Keep live payouts and real destination storage disabled until the contracts
and release requirements are met. No real funds, real destination saves,
OTP requests/entry, wallet signatures, terms acceptance, new access grants,
schema activation, merge or deployment. Financial confirmation stays with
the owner. Continue independent authorized local work without unnecessary
manual back-and-forth; report concrete supported-tool or contract blockers.
```
