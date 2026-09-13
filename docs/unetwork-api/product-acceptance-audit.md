# NodeHub product acceptance audit — 2026-09-13

## Current status update — 2026-09-13 UTC

The opening historical verdict below is retained as audit history. The current
loopback live canary now creates a disposable memory-only wallet and verifies a
real provider-audience sign-in, exact server-side wallet binding, all seven
aggregate account-read routes with `state: ok`, local replay rejection, unknown
license rejection, owner-selector rejection, and logout with upstream revocation.
It does not use fixture data and does not change licenses or financial state.

The latest automated suite contains 210 passing tests. A populated-account
visual acceptance record exists in the authentication findings, but the latest
agent-run browser check could not inspect the Coinbase extension page because
the browser security policy blocks extension URLs; that pending signature was
cancelled without signing. Lease/alias/settings writes remain intentionally
disabled pending provider authorization, side-effect, and readback evidence.

The contract audit now records the evidence that the controlled live canary
actually established instead of treating the entire authentication surface as
unknown. The production auth contract remains unverified, with these five gaps
still explicit: provider-wide SIWE nonce/replay consumption, supported wallet
type policy, CAPTCHA policy, production auth transport policy, and final
session-cookie design approval. This register does not enable upstream routes
or license mutations.

The current local visual QA pass rechecked the signed-out Overview in light and
dark themes plus a mobile-width viewport. The wallet/sign-in state remained
consistent across the top bar, rail, and connection card; the mobile navigation
collapsed into its modal menu; and the measured document had no horizontal
overflow. This does not substitute for populated authenticated acceptance.

## Verdict

**Not a fully working product yet.** All seven navigation pages render in the
user's Comet session, but that session still requires Unetwork sign-in. No
private rewards or account records loaded in this browser audit. Wallet
connection is complete; account authentication is not.

The existing BFF is running in `live` mode on loopback. No synthetic session,
fixture-mode server, copied portal token, or mock dashboard data was used to
make the running product appear authenticated.

## Fresh live evidence

- Comet: clicked Overview, Nodes, Rewards, Bridge, Licenses, Security, and
  Settings. Every page showed its correct heading, the same sign-in-required
  status, one sign-in button, and the real WMC/Ethereum reference names.
- Refreshed the account in Comet and repeated the seven-page check after the
  local fixes. Private account access remained unavailable.
- A newly generated disposable test wallet signed the exact localhost message
  through the existing server session module. At **23:51:43 UTC**, the actual
  provider exchange returned the mapped HTTP 403 category
  `UNETWORK_ORIGIN_NOT_ALLOWED`. No accepted session was established. No key,
  signature, token, or account identifier was retained in this report.
- Separate anonymous HTTP checks through the running Vite/BFF proxy:
  `/api/health` returned 200 with `mode: live`; `/api/session` returned 200 with
  `authenticated: false`; all seven account-read endpoints returned 401
  `SIGN_IN_REQUIRED`. These anonymous checks do not inspect Comet's cookies.
- `/api/reference/bridge-config` returned 200 with WMC and Ethereum, and
  `/api/reference/kyc-countries` returned 200 with 227 country entries.

## Page-by-page readiness

| Page | Implemented read views | Actual Comet result | Still required |
| --- | --- | --- | --- |
| Overview | Reward totals, earnings trend, license counts, recent payouts | Sign-in required | Real session; reconcile all totals and units against the owned portal account |
| Rewards | Summary, daily/cumulative trend, paginated payouts and allocations | Sign-in required | Real amounts, range controls and multi-page history acceptance; native withdrawals are not implemented |
| Trends | Account reward trend, fleet uptime snapshot, hourly incentives, withdrawal analytics, and per-license history picker | Sign-in required | Live populated read acceptance; fleet-wide daily uptime remains unavailable unless the provider returns it |
| Nodes | Fleet summary, paginated license performance, daily rewards | Sign-in required | Live populated-fleet validation; node detail/control workflows remain outside the implemented read view |
| Bridge | Chain count, in-transit count, request history | Sign-in required; public chain reference loads | Owned request/transit validation; native quoting, signing and transfers are not implemented |
| Licenses | Inventory, groups, summary and activation credits | Sign-in required | Real inventory/count reconciliation and paging; license mutations still open the official portal |
| Security | KYC summary and message counts | Sign-in required | Live identity-status validation; this is not a complete native security, KYC or messaging console |
| Settings | Lease defaults and marketplace preference | Sign-in required | Real preference readback; updates still open the official portal |

## Local defects fixed during this audit

1. Account-read HTTP 401 now invalidates the displayed sign-in state and clears
   private page data. It no longer leaves a stale signed-in header alongside a
   session-expired page. This applies to every account loader, including reward
   history. Temporary service failures do not automatically sign users out.
2. Canceled/obsolete reads cannot restore another account's data or invalidate
   a newer account's displayed session.
3. Failed KYC, messaging, and wallet-settings sources explicitly display
   unavailability instead of looking like an absent verification or preference.
4. The connection heading says “Unetwork sign-in required,” removing the
   potentially ambiguous “Finish signing in” wording.
5. Earnings-chart tooltips use a single text value, correcting the React
   rendering warning found by the new populated-page tests.

These changes preserve the authentication boundary; none removes the provider
restriction. The Supabase authentication review kept wallet readiness separate
from an authenticated session and did not substitute editable metadata for
trusted identity binding.

## Verification boundaries

The suite now contains **95 passing tests**. Added coverage renders the actual
page components with populated, empty and failed test inputs and exercises
resource loading, partial success, session failure, and stale-response handling.
Test inputs exist only inside the test process; these are not live-account or
authenticated browser results.

The build, contract registry audit, client credential-pattern scan, browser
artifact boundary audit, official portal bundle inventory audit, and live public
canaries pass. The bundle inventory scanned 85 assets without missing known
literal RPC/function names. Inventory coverage does not prove authorization,
data semantics, or implementation of every discovered endpoint. The credential
pattern scan covers `src` and `dist`, not an independent full security audit.

## What unlocks the next acceptance run

An administrator of Unetwork's actual auth project must approve the intended
NodeHub integration URI. For this local test, the exact value is
`http://localhost:5173/` in Authentication → URL Configuration → Redirect URLs,
preserving existing entries. This follows the documented [Supabase Web3 URI
validation](https://supabase.com/docs/guides/auth/auth-web3); the server rejection
was independently reproduced above. The connected tools do not currently grant
administrative access to that Unetwork project. The detailed provider evidence
and configuration boundary are in [live-connection-status.md](live-connection-status.md).

After approval, acceptance must establish a real wallet-bound session and load
each page against both an empty owned account and a populated owned account.
Verify reward units/totals, pagination, partial failures, account/chain changes,
refresh and logout, upstream replay behavior and subject isolation. Additional
provider requirements such as CAPTCHA or wallet-type policy may still emerge.

Native financial/account mutations require verified contracts, transaction
previews, explicit confirmation, failure/retry handling, and controlled acceptance.
External hosting additionally requires an approved HTTPS origin, durable
encrypted sessions, multi-instance rate limits, deployment/security review,
monitoring and live operational validation. Neither URL approval nor a green
local suite alone completes those milestones.

## Subsequent navigation and accessibility pass

The next goal pass found and corrected observable usability defects without
changing Unetwork's authentication policy:

- Section buttons became real `#/section` links. Reload, bookmarkable URLs,
  browser Back/Forward, active navigation, and per-page document titles agree.
- Mobile no longer exposes an offscreen sidebar to keyboard users. A native
  modal navigation drawer hides background controls, wraps Tab/Shift+Tab through
  its links, closes with Escape, and restores the trigger. Section changes focus
  the page heading. A skip-to-content link avoids repeated navigation traversal.
- Page descriptions now describe their actual sections; duplicate decorative
  copy was removed. Common button targets were enlarged and visible keyboard
  focus styling plus reduced-motion handling were added.
- The green primary-button text contrast improved from 3.60:1 to 4.78:1 on its
  solid background. Pale functional copy was replaced with darker text. This is
  a bounded color check, not a claim of a complete accessibility certification.
- Browsers without an injected wallet now explain how to use a wallet-enabled
  browser instead of offering a sign-in button that only returns a generic error.
- Connection checks show pending state, suppress overlapping clicks, and
  announce their outcome. The label does not imply that private metrics loaded.

Browser evidence: used all seven real navigation links, reload, Back/Forward,
skip navigation, native modal open/close, forward and reverse focus wrapping,
and Escape restoration in an isolated in-app browser. Tested widths 320, 390,
768 and 1280 with no document horizontal overflow in the wallet-unavailable
state. The tested mobile menu and connection-check buttons measure 44×44 CSS
pixels. No warnings/errors were returned by the browser log check. The suite
now contains **100 passing tests**, including stable navigation and unsupported
wallet rendering. No private account or populated responsive browser state was
fabricated for these checks; authenticated acceptance remains outstanding.

## Reward precision, chart integrity and request-lifecycle pass

The next pass reproduced a display defect directly from the previous formatter:
one micro-unit rendered as `0.00`, `21000` micro-units rendered as `0.02`, and
`1234567` rendered as `1.23`. Reward displays now round to exactly two decimal
places for a clean account view (`0.000001` → `0.00`, `0.021` → `0.02`,
`1.234567` → `1.23`). Missing or invalid values remain unavailable, not zero.
Unsafe numeric inputs are rejected rather than displaying an already-rounded
amount; source micro-units remain exact for calculations and chart totals.

Chart calculations now use exact integer sums, chronological UTC windows and
elapsed-day x positions. Missing dates break the line; missing amounts do not
become zero, and cumulative values after an unknown amount are unavailable.
Negative, zero, large and single-day values stay within the plot. Tiny nonzero
axis labels retain precision. Daily versus Cumulative is an explicit selector,
and the period control is labeled as chart-only. Date-only labels no longer
move to the previous day in negative-offset time zones.

Exact chart data is rendered only when expanded, 25 rows at a time. The chart
preserves every supplied point in SVG paths while bounding tooltip elements;
a 5,000-day model test covers the long-history path. Shared tables have names,
column-header associations, and a keyboard-focusable scrolling region with a
hint only when horizontal overflow is detected. Card headings now use h2 under
the page h1, and shared loading/error states expose status/alert semantics.

Account/reference data reads now cancel when their page lifetime ends and time
out after 15 seconds, including a stalled response body. Timeout, network,
malformed-envelope and session failures remain distinct; a timeout does not
sign the user out. This applies to the resource readers, not a claim that every
wallet-provider or authentication request has a client deadline.

Verification: **115 tests pass**, covering exact micro amounts, calendar dates
in three time zones, invalid records, UTC range edges, duplicate-day aggregation,
missing-value propagation, chart geometry, response-body timeout, caller
cancellation and actual component rendering. Comet still shows the real wallet
ready/account-sign-in-required state and real WMC/Ethereum reference names. The
updated browser reader also fetched the live public bridge configuration through
the local proxy successfully. Populated chart/table interactions remain
unverified in the real browser because account authentication is unavailable.
No populated account data or successful session was fabricated to bypass that
boundary.

## Theme toggle pass

The dashboard now exposes one header theme toggle with an explicit accessible
label and pressed state. The preference is stored under `nodehub-theme`, is
restored before the application paints, and follows the operating-system dark
preference only when no saved choice exists. The browser `theme-color` metadata
and native form controls follow the selected theme as well.

Shared shell surfaces, cards, tables, badges, connection states, the mobile
navigation dialog and earnings-chart labels use coordinated dark tokens. The
light theme remains the default fallback when storage or media-query access is
unavailable. Browser verification covered both visual modes, a real toggle
interaction, the wallet-unavailable state, and persistence across reload.
