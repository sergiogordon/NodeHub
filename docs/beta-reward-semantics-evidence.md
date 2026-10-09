# Private beta reward review: synthetic workflow and evidence

Checked on 2026-10-08. **Provider semantics remain unverified.** The existing
`REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED` flag stays false. This beta workflow
does not activate real reward evaluation, claims, payouts, or support delivery.

## Authoritative public sources checked

- [Unetwork official site](https://unitynodes.io/): its Digital Lease and Proof
  of Work sections describe configurable reward sharing between operators and
  node owners. They do not define the account-specific daily RPC fields.
- [Official 2026 litepaper](https://storage.googleapis.com/unetwork-io/UNETWORK_LITEPAPER_2026_V1.pdf),
  pages 5, 7 and 10: describes a lease percentage and distribution of network
  service fees. It does not identify the recipient represented by
  `statistics_license_daily.sumMicros`, its reporting timezone, pending
  inclusion, or a daily settlement rule.
- [Official FAQ](https://unitynodes.io/faq): the text available to the browsing
  tool did not provide a daily API contract.
- The official site's linked April 2026 UNO and 2026 ULO user-guide PDFs were
  identified, but the browsing tool could not fetch them because their file
  sizes exceeded its limit. They were **not reviewed**. `docs.unitynodes.io`
  and the Unity edge landing page did not yield API documentation in that tool.

These findings establish only general lease sharing. They do not establish
daily API semantics, and absence of a contract in the inspected material is
not proof that no contract exists. No signed-in provider endpoint was called,
no owner credential was inspected, and no support inquiry was sent.

## Unresolved contract questions

| Question | What remains necessary |
| --- | --- |
| Owner share | Provider confirmation that the daily amount belongs to the authenticated license owner after lease sharing, rather than an operator share or an unsplit total. |
| UTC boundaries | Definition of the row date, inclusive range boundaries and alignment between uptime and reward allocations near midnight UTC. |
| Pending amounts | Whether future-availability or incomplete allocation rows enter the daily total, and how changes are reflected. |
| Settlement | An explicit finality rule; a completed calendar day alone cannot establish settled rewards. |
| Sparse rows | A definition of missing/null uptime and missing reward rows; they remain unknown and cannot be converted to zero. |

The prior account comparison and required validation evidence remain in
[reward-review-provider-gate.md](reward-review-provider-gate.md). Synthetic
test success cannot substitute for those comparisons and a reviewed provider
contract. No production gate is lifted by this document.

## Testable beta flow

The beta-only authenticated account sandbox stores fixed synthetic evidence,
separate from real license/provider records. Six fictional licenses cover
high uptime with a low provisional reward, low uptime, above-threshold rewards,
missing uptime, unresolved attribution, and pending-only unknown rewards.
Amounts are integer micro-units displayed as **test units**, not money owed.
The reporting fixture is October 7, 2026 UTC; its date is a mock convention.

1. Run the mock review. One mock case appears; three uncertain rows remain
   unknown. Repeating review does not duplicate cases.
2. Review the case for investigation or dismiss it. Only open cases reviewed
   for investigation can enter the synthetic draft.
3. Prepare and read the mock support draft. Its locked recipient is
   `support@example.invalid`, and its body identifies all content as synthetic
   and provisional. Record mock draft review; nothing is sent or marked sent.
4. Simulate a later provisional reward revision. Any existing draft becomes
   stale. Re-run review to observe a mock recovery, which still establishes no
   settlement or real entitlement.

The pure synchronous simulator accepts only fixed action fields; provider URLs,
arbitrary records, recipients, send/claim/payout and certification commands are
rejected. It imports only `ProviderError` and has no network, provider service,
queue, credential or dispatch capability. The enclosing beta sandbox owns
authentication, account isolation, persistence, CAS and mutation-id fences.

Eleven focused simulator tests cover missing/malformed records, exact integer
thresholds, immutable account fixtures, review prerequisites, stale drafts,
bounded execution, unauthorized command fields and the unchanged production
semantics gate. The release owner performs integrated regression, independent
review and responsive browser checks before beta deployment.
