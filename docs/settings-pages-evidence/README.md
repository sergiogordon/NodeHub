# Settings pages evidence

Six deep-linked pages under Settings: General, Account and Plan, Lease Preferences, Suggested Replies, Support Knowledge, Scheduled Automation. Existing identifiers, API paths and consent/upload behavior are preserved. All 755 source blobs in the local baseline matched GitHub production main bfd9384a1af34e889ac8d1ab08809a92ac6ad092 before changes; the terminal lacks GitHub credentials, so the isolated worktree uses a verified snapshot and the connected GitHub API for publication.

## Changes

- A compact Settings navigation separates appearance, membership, lease defaults, AI replies, private knowledge and scheduled checks.
- General exposes light/dark and wallet-scoped accent controls, including keyboard arrow/Home/End navigation.
- Account and Plan retains subscription/usage warnings and collapsed identifiers. Lease current values are collapsed; review and verified-save controls remain.
- User-visible Luna labels become AI suggested replies, including enable/disable buttons, errors, notices and related message diagnostics. Internal names/model URL remain stable.
- Page switches use restrained native View Transitions when supported, with reduced-motion support, keyboard links, focused visible headings and responsive navigation.
- Edited lease, automation, knowledge, guide and credential/consent forms warn before leaving. Requests in progress block exits. Declined Back/Forward traversal retains the original history entry. Accepted rapid departures clear credentials and consent.
- Suggested Replies, Support Knowledge and Automation modules load when selected; provider account failures do not obscure General or membership information.

## Validation

- npm run verify passed: lint, TypeScript/build, 1,487 BFF/unit cases, 131 CI script cases, simulated messaging and account transport checks, contract/security/client/bundle audits and public read-only canaries. The existing public bundle/country/config audits contact unauthenticated provider/public endpoints; all interactive Settings/provider/model flows use synthetic transports. No paid model calls, customer sends, credential access or deployment.
- Settings browser: 16 workflows and 56 responsive layouts; six pages in light/dark at 375, 768, 1280 and 1440px. No overflow or browser errors. Covers stale reviews, unconfirmed saves, delayed saves, preserved private drafts, accepted/declined link/Back/Forward/direct-hash navigation, repeated transitions, keyboard/focus, reduced motion, revoked session and transport recovery.
- Suggested Replies browser: 36 scenarios across four widths using real encrypted SQLite service and synthetic OpenAI transport. Key rejection/redirect/slow checks, exact two-part consent, stale revision, deletion cancellation, lost responses, retries, rapid credential clearing, session expiry, zero sends and browser errors.
- Knowledge editor: eight workflows and four widths with generation disabled, covering previews, stale and uncertain publication, conflicts, polling interruption/recovery and account/origin isolation; zero paid calls and browser errors.
- Independent Sol6.1High review is clean; see review.md. git diff --check passed.

## Integration

No files moved. App.tsx now mounts SettingsPages on the Settings route; the legal worker's authenticated-shell acceptance can be integrated independently around that branch. LunaSettings no longer renders LunaKnowledge; SettingsPages mounts the stable component directly on #/settings/support-knowledge.

Only shared consent-worker file edits: luna-knowledge.tsx adds useSettingsDirty(!demo && dirty, !demo && (busy || previewBusy)) and replaces two visible Luna labels; luna-guides.tsx adds useSettingsDirty(dirty, busy). Keep these imports/calls while integrating its upload-checkbox changes. luna-ocr-consent.tsx, legal/backend consent, deployment config, migrations and published knowledge are unchanged.

The baseline community-access configuration test still expected text-only OCR; it now asserts the supplied reviewed Google provider and 100-page/$0.15 cap, without editing wrangler.jsonc.

Draft only. Parent owns final integration, beta-first deployment and merge. Required GitHub checks remain subject to exhausted Actions minutes and must not be bypassed.

## Screenshots

All account content and allowances shown are synthetic fixtures, not live CCV data. Desktop images are 1440px/light; mobile images are 375px/dark.

| Page | Desktop | Mobile |
| --- | --- | --- |
| General | [View](screenshots/general-desktop.png) | [View](screenshots/general-mobile.png) |
| Account And Plan | [View](screenshots/account-and-plan-desktop.png) | [View](screenshots/account-and-plan-mobile.png) |
| Lease Preferences | [View](screenshots/lease-preferences-desktop.png) | [View](screenshots/lease-preferences-mobile.png) |
| Suggested Replies | [View](screenshots/suggested-replies-desktop.png) | [View](screenshots/suggested-replies-mobile.png) |
| Support Knowledge | [View](screenshots/support-knowledge-desktop.png) | [View](screenshots/support-knowledge-mobile.png) |
| Scheduled Automation | [View](screenshots/scheduled-automation-desktop.png) | [View](screenshots/scheduled-automation-mobile.png) |
