# Single-owner CCV Free-plan pilot assessment — 7 October 2026

Paid remains deferred. **GO for the completed offline workflow pilot; conditional GO for a separately approved, owner-only Free evaluation of manual review/configuration. NO-GO for claiming reliable Free capacity for the complete reply-generation workflow.** No deployment, production write, billing/limit change or live inference/outreach occurred. A customer-ready release and an experimental owner evaluation have different evidence requirements; this report does not call the candidate production-ready.

Candidate PR #62 remains at **3d1bbb74ad3ae9bd177d7c70ee3183d27d8cee47**, with a clean tracked tree. Main baseline is **072d17efa426de2de72962aceab39f2e162be71c**. This assessment changes no application code or quota. No 10,000-tenant fixture or maximum-size guide/history prerequisite was used.

## Actual source and workflow coverage

All four existing CCV archive files were compared byte-for-byte with main, imported into the actual local workerd D1 adapters through the authenticated owner BFF, processed, read back block-by-block and downloaded unchanged:

| Source | Bytes | Native review blocks | Git blob |
| --- | ---: | ---: | --- |
| unetwork-ccv-support.md | 31,302 | 6 | 9e917011213e72fd9b1c8e1cfd16933edc349195 |
| runtime-skill.json | 32,540 | 6 | 6d0aa023efe106b4b93230170a1b1f42b1cbaba4 |
| ccv-2026-09-29.json | 7,819 | 2 | 79c501a70b4febb92088c453a5c2fbad0e97ed4e |
| manifest.json | 2,032 | 1 | bfe16c9a676c9d69cc27b4ec90b664596b7ed00f |

Total: **73,693 bytes, 15 native blocks, one synthetic authenticated tenant**. `runtime-skill.json.text` exactly duplicates the complete Markdown text; retaining/importing both is conservative archive coverage, not a requirement to publish duplicate runtime instructions. None of the four files was shortened or changed.

Historical CCV material includes unreviewed facts and protected instructions/split assertions. Local capacity publications therefore use **explicit neutral guidance with the same character count per native block**, leaving every native source block intact. These are synthetic capacity surrogates, not owner approval of CCV facts. This establishes workflow and volume preservation, not semantic migration approval or production tenant mapping.

The three final repeated runs each exercised 109 measured cases / 371 timed invocations: **1,113 timed invocations and 27 actual-BFF mocked replies**, with no external egress or paid provider calls. Publication states were one canonical Markdown guide/version; three imported guides/versions; and all four guides plus a short text publication/five versions. Source volume and history increase together, so this is not an isolated experiment on history growth. Additional archive/rollback operations exercised recovery through nine versions in the final run. A 54-character supplementary draft was tested; this is not a benchmark of every possible 12k-character editor draft.

Free deterministic previews, all page edits/reviews, explicit publication, published snapshot/source provenance, actual authenticated mocked reply generation, archive, earliest-publication rollback and full-guide restoration passed. Local raw-file expiry/purge deliberately made original downloads unavailable while preserving **every native block**, unchanged published retrieval and earliest-publication rollback. Repository source archives remain unchanged. Thirty-eight focused community/knowledge security and suppression tests passed with zero failures/skips.

## CPU observations and baseline

Real local workerd with production compatibility settings, encrypted D1 and real wallet challenge/signature/session/owner boundaries. The sampler uses 100µs CDP wall-delta-weighted active JavaScript/GC samples. These are **not Cloudflare billed invocation CPU**. Native work, profiler/scheduling/GC effects and complete fresh-process/module startup remain uncertain. Cold cases reconstruct actual runtime/stores, or service objects for service-only retrieval. D1/network wall waits are not treated as CPU evidence. No concurrent profiling runs were performed.

| Flow | Sampled active CPU, milliseconds | Meaning |
| --- | ---: | --- |
| Main warm session | median 5.0; p95 7.3 | Existing owner boundary |
| Main reconstructed cold session | median 15.5; p95 17.3 | Existing cold overhead already exceeds 10ms locally |
| Main mocked reply, warm | median 25.4; p95 26.1 | Substantial inherited reply cost |
| New runtime with no private knowledge, mocked reply warm | median 23.5; p95 41.6 | Adding the new runtime alone does not explain the whole reply cost |
| Knowledge review, one publication, warm | repeated medians 3.6–5.3; highest within-run p95 17.2 | Small normal state, but no strict tail guarantee |
| Knowledge review, five publications, warm | medians 5.0–5.2; highest p95 7.0 | Actual preserved-source pilot state is far smaller than prior max-history fixture |
| Knowledge review, five publications, reconstructed cold | medians 14.6–18.2; highest p95 20.2 | Cold cost still matters |
| Primary 31KB guide upload | 12.1–13.2, three one-shot samples | Actual initial import exceeds 10ms locally |
| Primary guide processing, warm steps | 11.7–16.5 | Even actual source import warrants CPU verification |
| Primary guide publication | 7.8–9.2, one-shot samples | Near the allowance; no distribution guarantee |
| Supplementary text publication | 6.4–7.9, one-shot samples | Smaller reviewed publication |
| Retrieval only, first guide | warm medians 4.0–4.5 | Service-only; not a complete reply request |
| Retrieval only, all four guides/five versions | warm medians 7.2–8.4; highest p95 12.9 | All sections remain readable, selected context is bounded |
| Actual BFF mocked reply, first guide/version, warm | medians 31.6–33.9 | Minimum meaningful initial guide still has insufficient demonstrated Free headroom |
| Actual BFF mocked reply, all sources/five versions, warm | medians 44.4–48.7 | Not explained solely by hypothetical future tenant scale |
| Actual BFF mocked reply, one/five versions, cold | 58.7–60.4 / 53.8–75.5, three one-shot samples each | Full reply path plus reconstruction |
| Community review, five pending jobs, warm | medians 5.6–6.7; highest p95 8.3 | Standalone owner QA remains small |
| Community settings, five jobs | medians 7.3–8.5; highest p95 11.0 | Occasional local overrun |
| Community human rejection | 4.8–6.3, one-shot samples | Durable review mutation passed |
| Community expiry, five jobs | 8.9–10.3, one-shot samples | Small queue still lacks strict worst-case headroom |

One-shot sample ranges are not meaningful p95 distributions. The complete JSON retains all medians, tails, cold cases, function frames and wall timings. No inconvenient overrun was discarded. Earlier failed harness attempts were corrected to supply required publication-review acknowledgments and bounded valid mock claim spans; guards were not weakened.

This baseline matters: today's single-owner main also samples above 10ms on cold initialization and reply generation. It prevents attributing every warning to the new feature or declaring Paid mandatory from local profiling alone. It also does not prove that the candidate is safe under Free's per-invocation allowance. Ordinary Cloudflare-reported CPU/error evidence is the remaining boundary.

## Bounded pilot and stop/upgrade rules

A separately approved evaluation should use the one verified owner, the complete existing archive, sequential manual actions, an initial one-guide publication progressing through the measured four-guide/five-publication state, and no new bulk imports or other owners. Five ordinary publication versions are an observed test input, **not a quota that blocks recovery**; archive/rollback must remain available. Community QA was measured with up to ten stored jobs and five pending reviews; production review remains disabled, and any review-only enablement needs its existing release decision. Automated planning, dispatch, OCR, recurring community jobs and paid inference remain off. The community defaults still enforce configurable 7/30-day nonresponse behavior, shared contact cooldown, STOP/mute, open-support suppression and finite review/dispatch authorization.

No lower upload/history/guide limits were introduced. They would require visible product limits, clear rejections and reserved recovery access; lowering data limits would not fix the already-over-budget empty-knowledge/main reply path. The measurement boundaries above are operating constraints for an experiment, not hidden enforced product limits or a CPU guarantee.

Use existing Cloudflare CPU/error metrics and invocation logs, not a new paid monitoring service or recurring production job. After separately authorized release work, ordinary owner requests should establish cold/warm CPU for review, imports and publication before broader feature activation. Local mocked replies do not authorize live model calls. Free deterministic previews and production read-only smoke cannot validate billed CPU for the full generation path.

**Stop the pilot immediately** on Error 1102/`exceededCpu`, incomplete guide progress, lost original/native source, inconsistent publication/recovery, unauthorized/cross-tenant access or unexpected inference/outreach. Inspect durable state and the exact original idempotency key before any retry; do not blindly create a new operation or repeat an uncertain model/send attempt. Pause the relevant feature through its existing controlled path and recover the last reviewed immutable publication/source inventory. Do not downgrade or delete schema/data as a rollback.

**Reassess optimization versus Paid** when supported ordinary requests repeatedly reach/exceed 10ms billed CPU, recurrent resource-limit errors prevent the pilot workflow, or meaningful growth adds larger/new guides, more history, concurrent owners or frequent cold hydration. A sustained p95 approaching 8ms is a proposed early warning to remeasure before expansion. Approaching actual Free request/D1/Queue daily quotas is a separate trigger. A second customer or a synthetic 10k case alone is not automatic authority to upgrade. Any paid plan, CPU-limit adjustment, inference or outreach activation remains a separate explicit decision.

Official boundaries: [Workers CPU and other limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing/Free quotas](https://developers.cloudflare.com/d1/platform/pricing/), [Queues pricing/Free quotas](https://developers.cloudflare.com/queues/platform/pricing/).

## Published evidence and reproduction

- [Checked summary](summary.json): all three repeated case statistics, source blobs, runtime/harness SHA-256 and controls.
- [Final complete-workflow report](current-final.json), [main control](main-control.json), [new empty-knowledge control](current-empty-control.json): full measured cases, frame coverage and function samples. The final report adds post-retention recovery checks after all timing cases.
- Repeated raw reports and offline harness remain in the cloud workspace under `artifacts/ccv-free-pilot/`; their paths/digests are retained in the summary. Those local paths are not downloadable GitHub files. No application/profiling script was changed in the docs publication.
- [Mac cutover handoff](../../../features/community-manager/luna-community-free-pilot-release.md) and [reviewed source/migration inventory](release-inventory.json).

Measurements and security review bind application commit `3d1bbb74ad3ae9bd177d7c70ee3183d27d8cee47`; the accompanying docs-only release child does not re-label them as a new runtime measurement. Use the exact release head/tree announced in PR #62, not an old PR60 archive.
