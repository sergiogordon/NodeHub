# Local workerd capacity review — 7 October 2026

**Initial combined release: NO-GO for a Free-plan capacity sign-off with the
current enabled Luna configuration. Community planning/outreach remain disabled.
This is a concrete local capacity finding, not a remote-staging prerequisite.**

The originally reported 12.8297 ms/request estimate was the local
`/community` fixture calling `createBroadcastCommunity().status()`. Its public
route is `GET /api/licenses/messaging/broadcast/community`. It was a service
profile, without the complete BFF/session boundary. The service decrypted its
bounded 50-job list twice on every request, even with no expired reviews.

Production `wrangler.jsonc` does **not** configure `NODEHUB_COMMUNITY_REVIEW`.
Without that flag the store is absent, `/api/session` reports
`communityAvailable: false`, and the community status service refuses before
reading/decrypting jobs. Neither source-controlled planning nor delivery can be
enabled by an environment flag. The 50-job status workload therefore belongs to
a future community-review enablement; it does not run on the current normal UI
path. Existing shared messaging-contact hooks are also disabled with that flag.

However, production **does** configure `SUPPORT_ASSIST_SELF_SERVICE=1` and
`SUPPORT_KNOWLEDGE_TEXT_ONLY=1`. Large encrypted knowledge status and native
text/Markdown guide processing remain reachable by authenticated owners. Those
enabled initial-release paths also exceed the 10 ms allowance in these local
samples. Leaving community dispatch disabled does not remove those risks.

## Changes made

- Status uses one encrypted list snapshot normally. If any expiry CAS is
  attempted, it still re-reads, including after a lost race. A concurrent normal
  GET may show an older observational snapshot; approval and dispatch retain
  their independent fresh checks, durable session/publication/contact fences,
  and CAS. No cached status becomes send authorization.
- Storage envelope encoding/decoding uses native typed-array base64 codecs when
  available in workerd, avoiding JavaScript loops over each encrypted byte.
  Older Node/V8 uses the original fallback. The strict alphabet, envelope v1,
  HKDF labels, AES-GCM, random IV, authenticated record identity, plaintext
  bound, and indistinguishable decrypt failures remain unchanged. Existing
  ciphertext needs no migration or key change.

No plan/limits, freshness, authorization, tenant boundaries, reservation
accounting, dispatch gates, or production configuration changed. No new
architecture, credentials, services, recurring jobs, or provider calls were
introduced.

## Measurement validity

The follow-up uses actual local workerd through Miniflare with the repository's
compatibility date/flags, actual encrypted D1 adapters and migrations, and the
real Cloudflare runtime/BFF configured for production. A locally generated
synthetic wallet performs real challenge/signature authentication against stub
token/user responses. Other upstream calls, paid inference, queue sends and
external egress fail immediately. Fixture setup is excluded from measurements.
Miniflare's transport Host is normalized to its preserved logical URL only in
the fixture before entering the unchanged canonical-host/authentication checks.

The workerd DevTools CPU profiler samples at 100 microseconds. Reports separate
sampled active JavaScript/GC from the `(program)` bucket and idle; they also
publish non-idle estimates including `(program)`. Wall time is separate and
**never** treated as CPU allowance evidence. Function frames establish that the
application isolate was profiled. A very short/native-heavy invocation can miss
application frames or have zero active samples; that is not zero billed CPU.
Timestamp deltas, host scheduling, GC/JIT and profiling overhead introduce
uncertainty. Native off-isolate work and cold module parsing/startup are not
established. A fresh-runtime case reconstructs the actual runtime/stores and
hydrates real D1, but is not a complete fresh-process startup measurement.

These are capacity-warning estimates, **not Cloudflare billed per-invocation
CPU or a production pass/fail test**. Concurrent measurements are per batch;
dividing a four-request batch by four is an average, not an individual worst
case. Repeated runs varied; faster averages do not prove a 10 ms guarantee.
Cloudflare documents the Free 10 ms CPU allowance and local DevTools profiling:
[limits](https://developers.cloudflare.com/workers/platform/limits/),
[CPU profiling](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/).

## Results

Numbers below are sampled active JavaScript/GC milliseconds. Baseline is the
reviewed `d630a1c85c28203ba3e830bb751bc00d97df46da` implementation. Current is
the changed runtime bound by SHA-256 in `capacity-current.json`; its `head`
field identifies the starting commit, not an assertion that the working tree
was already committed.

| Workload | Baseline median | Current median / p95 | Interpretation |
| --- | ---: | ---: | --- |
| Service status, 50 jobs | 11.98 | 6.74 / 9.65 | Duplicate decryption removed; service estimate alone is insufficient |
| Full authenticated BFF status, 50 jobs | 13.08 | 7.32 / 10.02 | Future review enablement still lacks reliable headroom |
| Full BFF status, owner 2,048 jobs + foreign 2,048 jobs | 14.03 | 10.59 / 28.57 | Response stays bounded to 50; tenant maximum is not safe to sign off |
| Community gate disabled, 50 jobs | 4.42 | 4.38 / 5.91 | No community jobs are read |
| Community gate disabled, max job histories | 4.20 | 4.23 / 11.36 | Warm gate is small; observed tail still cannot prove a guarantee |
| Review summary, max job histories | 5.49 | 5.24 / 6.19 | Metadata counts; no job payload decryption |
| 50 expired reviews | 31.83–40.81 | 36.84–44.78, three independent runs | Per-job expiry CAS/re-encryption remains costly; gate stays off |
| Knowledge status, one ~12k-character publication | 6.24 | 4.74 / 9.13 | Normal small state does not establish larger bounds |
| Knowledge status at accepted storage boundary | 23.51 | 23.62 / 28.94 | Enabled initial-release risk |
| Text guide step, 240k characters / 40 blocks | 15.75 | 16.35 / 21.76 | Enabled initial-release risk; every step reads the complete source |
| Guide list after 240k-character processing | 5.51 | 5.95 / 8.83 | Listing is smaller than processing |
| Fresh runtime, review disabled, 10,000 tenants | Not sampled | 103.01–152.21, two runs | Existing global tenant hydration risk |
| Warm authenticated session, 10,000 tenants | Not sampled | 4.81 / 5.39 | Warm cost does not excuse cold hydration |

The original 12.8 ms finding is reproducible at approximately 12.0 ms on the
representative 50-record service fixture. The single-read-only intermediate
run was 7.08 ms service / 9.59 ms BFF. The final native-codec run does not make
every larger workload faster; variation and native/D1/serialization work remain.

Bounded fixture coverage:

- Maximum 2,048 stored jobs for the owner and another tenant. Jobs use distinct
  recipients, real encrypted adapter records and representative eight-reference
  provenance. This is not a claim to cover every possible 64 KiB job envelope.
- Maximum 10,000 tenant accounts, each with complete valid owner rows. No maximum
  100-member × 120-period × billing-history Cartesian product was constructed;
  even the smaller complete-owner maximum already shows a cold-capacity risk.
  `d1-tenant-store.mjs` and `tenant-directory.mjs` are unchanged from main, so
  global hydration is inherited, not introduced by this performance fix.
- Requested 50 knowledge publications using nearly 12,000-character drafts.
  The real 1,400,000-byte aggregate storage bound rejected further growth after
  10 publications (with the next saved draft). The last accepted encrypted state
  is 1,845,158 characters/bytes of ASCII ciphertext. The report retains the
  `KNOWLEDGE_STORAGE_LIMIT` rejection; it does not silently shrink the fixture
  or pretend 50 large publications were accepted.
- Conversation fixtures with 99 and 100 messages, each 5,000 characters. The
  incomplete 100-message case remains suppressed. Preview samples have no
  activation authority and do not dispatch.
- Four concurrent requests: max community-history batch average ~8.31 ms per
  request; large knowledge ~18.25 ms per request; 10k-tenant warm session ~2.59
  ms per request. These averages do not bound the slowest invocation. Expiry and
  stale-status races also have independent functional/CAS regressions.

## Verification and review

The new repository tests cover normal single-read status, expiry losing a CAS
to another operator, simultaneous expiry, and actual native/legacy cross-codec
AES-GCM reads through the 64 KiB plaintext bound. Independent reviewer probes
also verify that a stale GET cannot approve a concurrently rejected job, and
that an expiry race preserves an `unconfirmed` barrier.

Independent native codec parity compared 8,296 vectors in actual workerd,
including all two-character encodings, three-character pad-bit variants,
malformed alphabets/lengths/types, and byte lengths through 65,552 ciphertext
bytes. No authorization or encryption compatibility blocker was found. Full
verification and exact final-head independent review are recorded in the draft
PR handoff; capacity concerns remain blocking despite functional/security passes.

Reproduce without live services:

```sh
node scripts/community-capacity-profile.mjs baseline
node scripts/community-capacity-profile.mjs current
```

Raw profiles remain local under `artifacts/community-capacity/`. Sanitized
reports are available for remote review:
[baseline](../../archive/luna-community-evidence/capacity-baseline.json),
[single-read intermediate](../../archive/luna-community-evidence/capacity-single-read.json),
[final runtime](../../archive/luna-community-evidence/capacity-current.json).

## Release decision and next architectural discussion

**Community review/planning/outreach enablement: NO-GO.** Review status can
exceed the allowance at its legal job-history bound, and expiry is substantially
over it. Gates remain unchanged and off. No owner setting or roadmap statement
creates standing permission to send.

**Initial combined release on the verified Free allowance: NO-GO capacity
sign-off for the current configuration.** The community 50-job path itself is
excluded by the disabled flag, but large Luna history and text-guide steps are
enabled. Public/functional/security tests cannot prove those workloads fit.
Personal-Mac production read-only smoke can later resolve the proxy smoke
blocker; it does not resolve these local CPU findings.

Before implementation, discuss separately: bounded per-chunk native guide
processing instead of decrypting/re-parsing the entire source each step;
separating active knowledge reads from immutable publication history without
weakening aggregate revision/rollback proofs; bounded expiry work outside the
50-job response while preserving CAS and uncertain-delivery barriers; and the
existing tenant-directory hydration/read-through design for cold requests.
These are proposals, not changes made or activation approvals. They require a
reviewed storage/retrieval design. Do not raise the plan/CPU/subrequest limits,
silently lower accepted quotas, weaken freshness/fences, or substitute a generic
staging gate. Planning, outreach and OCR stay disabled while that decision is
pending. No production writes were performed.
