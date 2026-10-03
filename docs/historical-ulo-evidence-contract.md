# Historical ULO evidence handoff for CCV

This server-only normalized contract supersedes PR31's unverified lifetime UPS
projection as an earnings proof. PR31's old endpoint must remain held. It is
not a new provider API, deployed endpoint, configured credential, or eligibility
decision. The CCV writer owns claimant capture, the earning window, permitted
reward categories, the 5 UP policy and claim review UI.

The October 3 policy clarification restricts qualifying evidence to earnings
from CCV-issued licenses. The server-owned expected license/lease binding must
come from the verified CCV assignment, rather than the claimant's other
licenses or account-wide totals. Whether withdrawn credits count, whether the
policy requires credited earnings or current balance, and the earning window
remain unresolved. This validator does not decide those policy questions.

`server/historical-ulo-evidence.mjs` returns either `evidence_verified` with an
exact decimal micro-UP amount or `unknown` with no amount. It deliberately
leaves `thresholdComparison` unknown: certification of evidence cannot approve
a claim or initiate a payment. The only currently exercised contract is the
synthetic fixture in its test file. No live provider contract is certified.

The consumer supplies a server-owned expected binding:

```json
{
  "tenantId": "acct_synthetic",
  "claimantSubject": "ulo_synthetic",
  "ownerSubject": "uno_synthetic",
  "licenseId": "license_synthetic",
  "leaseId": "lease_synthetic",
  "policyId": "ccv_policy_fixture",
  "period": { "startAt": "2026-09-01T00:00:00Z", "endAt": "2026-10-01T00:00:00Z" },
  "rewardCategories": ["task"]
}
```

The dates above are illustrative. The period is UTC, inclusive start and
exclusive end. Do not accept these identities, categories, period or provider
certification flags directly from an applicant. The approved integration must
derive them from authenticated claim/policy records and independently bind the
provider subject to the claimant. Tenant and license ownership alone do not
establish historical operator identity.

UTC timestamps must be exactly representable in milliseconds. Zero-padding
after the millisecond fraction is accepted; nonzero submillisecond fractions
return unknown until a separately reviewed precision adapter exists. Earning,
lease, observation and finality boundaries are never silently truncated.

Two evidence bases are defined:

| Basis | Required proof |
| --- | --- |
| `direct-ulo-credit` | Actual recognized operator-net UP credits, each bound to claimant subject, license, lease, earning period and permitted reward category. |
| `historical-owner-share` | Certified gross UP amounts with independently rounded owner/operator allocations, plus the immutable lease revision effective at each earning instant, its owner/operator identities and complementary shares. Distinct revisions of this bound lease must have nonoverlapping half-open effective intervals; adjacent revisions are valid. Provider certification must establish matching gross basis, absence of recipient-specific adjustments, certified gross representation and independent per-recipient half-away-from-zero rounding. Rounded owner-net micros alone are insufficient. |

For the second basis, a certified gross allocation of 10,000,000 micros at
historical UNO45%/ULO55% verifies 4,500,000 owner and 5,500,000 operator micros.
A 3-micro gross allocation produces 1 owner and 2 operator micros; inverting the
rounded owner amount would incorrectly produce 1 operator micro. Today's split is never substituted.
A zero owner share cannot yield an inferred operator amount. Signed corrections
retain their sign and effective earning period; sums use decimal strings and
BigInt, including amounts beyond JavaScript safe integers.

Every normalized snapshot must identify the reviewed provider contract and its
revision, snapshot and ledger revision, observation and finalized times, unit
UP, and the same expected binding/period. Coverage requires an independently
known row count, terminal page confirmation, verified source filters, stable
head/tail revisions, complete retention and complete corrections. A snapshot
is at most 15 minutes old and finalized through the period end. Direct rows
carry `license_operator` / `ulo-net-credit`; inferred rows carry
`license_owner` / `uno-net-credit` and a historically bound lease record.
These are normalized semantics requirements, not a claim that raw provider
fields already satisfy them.

Missing evidence differs from a complete zero ledger. Missing pages, duplicate
IDs, drift, stale or future observations, foreign subjects/leases, unsupported
categories, lifetime UPS, unsafe numeric amounts, unknown historical splits or
unfinalized corrections produce no claim amount. Retries evaluate the same
snapshot deterministically and perform no writes.

## What remains necessary before a live integration

1. An authorized read-only operator ledger sample tied to the claimant and
   assignment, or owner allocations with historical lease revisions. The
   existing owner's authenticated `rewards_get_allocations` reader cannot be
   assumed to read a different user's operator credits.
2. Provider documentation or witnessed source contracts for earning timestamp,
   units, signed correction attribution, retention/deletion behavior, finality,
   paging/index counts and stable revisions. Existing `completedAt` owner-day
   grouping is not automatically a certified effective earning timestamp.
3. Claimant-to-subject/lease binding, eligibility window and allowed categories
   from CCV's policy owner. An owner wallet or currently active lease is not
   sufficient historical claimant proof.
4. A reviewed read-only adapter and exact authorized tenant scope. No service
   token, persistent credentials, permissive cross-tenant access, route activation
   or payout is introduced by this contract.

Until those conditions are proved, the adapter must return
`PROVIDER_CONTRACT_UNVERIFIED`; the CCV UI can request review or evidence without
presenting the lifetime metric or a current-split estimate as eligible earnings.

## Inspection of existing evidence and PR66 compatibility

On 2026-10-03 this task inspected current main's allocation validator, selected
owner-allocation reader, redacted authenticated fixtures, earnings-perspective
documentation, the signed-in September23 reward comparison, PR31's exact source,
and the current public official portal bundle (85 assets, complete audit).
This establishes the existing read surface and its limits; it is not a new
authenticated provider capture. The cloud attachments contain the prior trial
source handoff, with no authorized historical operator ledger sample.

| Existing source | What is established | Missing for claimant earnings |
| --- | --- | --- |
| `rewards_get_allocations` / allocation schema | IDs, authenticated `userId`, type, integer `amountMicros`, optional license/lease IDs, created/completed/available timestamps; selected owner reader filters `license_owner`, validates subject/license and fully walks pages. | Cross-user operator authorization, gross amounts, historical claimant/lease revisions, immutable ledger revision, deletion/correction retention and finality. |
| September23 signed portal/U-Dash comparison | Owner-incentive UI entries broadly agree with a rounded owner display and a currently shown45/55 split. | Exact raw daily micros, consistent historical lease state, earning cutoff/time semantics and settlement; the provider-review gate remains closed. |
| Current lease and lifetime UPS | Current share direction and provider-reported performance; PR31 explicitly marks perspective/history/binding unknown. | Historical credit attribution, campaign window, effective split history and actual claimant credits. |

The actual allocation validator has no gross-amount, effective historical split,
native revision or finality field. Merely labelling this existing response with
the normalized contract's certification flags would be false. The current
`completedAt`-based owner-day chart is a display estimate, not a certified
campaign earning period or payout proof. Public RPC literals do not establish
private account-specific semantics.

The exact CCV consumer proposal inspected is [PR66's contract at
`d4bd79c`](https://github.com/sergiogordon/ccv-website/blob/d4bd79c96c49a682da1a3ca57a8df3552895e8f6/docs/early-match-historical-evidence-contract.md).
Its optional `historicalEarnings.version=1` extension is not emitted here.
Neither `exact_ratio` nor `floor_segment` is certified by the existing source.
Even flooring an inverse ratio of a rounded owner amount can overstate operator
earnings: gross5micros at UNO10%/ULO90% independently rounds to owner1 and
operator5, while floor(owner1×90/10) is9. Certified gross or direct operator
credits are required before mapping an evidence amount into that proposal.

The version2 request has no claimant or requested period. A versioned follow-up
must bind CCV's authoritative claimant/assignment and server-owned policy window
to NodeHub's authorized source before reading evidence; it must not infer them
from current ownership or accept a provider-chosen campaign window. Native
source revisions, capture/finality and contiguous segment coverage still need
proof. Signed corrections must be included in any nonnegative segment amount;
a negative net segment cannot be silently clamped to fit an unsigned contract.

The minimal source request is an existing authorized read-only sample for the
claimant's operator credits, or certified gross allocations with immutable
historical lease revisions, plus the provider's timestamp/correction/finality
contract. Parent is researching the campaign policy. No policy window, claimant
identity, rounding method, live endpoint, new credentials or payout is guessed.
