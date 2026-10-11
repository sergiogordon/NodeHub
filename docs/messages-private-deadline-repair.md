# Private Messages deadline repair

This retained child of production `0a663ea8a7236732b5beb278027b2b4768cee699` changes only the provider used by the existing private `OwnerManualDraftApi` entrypoint. The public production runtime graph, general provider, application assets, bindings, frozen License Pass gates and beta-only feature boundary are preserved. No migration is needed.

The draft and mandatory tone review previously shared one 30-second timer. A synthetic 20-second draft plus 20-second tone review fails under that shared deadline. Each phase now has its own maximum 30-second deadline encompassing guarded token counting, generation and response reading. There remain at most two generation calls, unchanged token/cost ceilings and no automatic retry or initial-draft fallback. Post-await abort checks reject late response success. Existing storage, budget and consent fences remain in force.

The credential-safe transport can turn an abort into `PROVIDER_TIMEOUT`. The provider now recognizes that fixed code and its abort signal, reports `MODEL_TIMEOUT`, and records only bounded stage categories. It never exposes raw error text, credentials or customer content. The matching beta client patch displays these categories and accepts a 72-hour context crossing four UTC calendar dates.

These mechanisms are reproduced regressions, not proven explanations for both historical incidents: the first actual response was not captured, and the second persisted no transport/body error detail. The two authorized paid attempts are consumed. Local fixtures and read-only deployment checks do not prove a successful live model reply. Further paid inference requires separately bounded authorization.

Deploy only after full verification, independent review, exact source publication, sealed runtime and unchanged target metadata checks. Keep beta drafting paused and all existing canonical reservation rows unchanged. Preserve the prior production Worker as rollback; never delete or refund a reservation to enable another attempt. The source-graph supplement binds the sole private provider delta to deployed0a while retaining historical manifests unchanged.
