# Operator reissue storage work

Reissue is not yet available. Migration 0060 introduces a non-allocatable
`reissuing` pool state for the future operator workflow; the migration has not
been applied by this work.

TODO: When the reconcile work from sibling PR #173 is integrated, ensure every
reconcile path skips `reissuing`, regardless of the hold's lock deadline. Only
the same reissue operation or an explicit administrative recovery may resume it.
