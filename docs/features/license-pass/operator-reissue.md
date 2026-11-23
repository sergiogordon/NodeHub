# Operator License Pass reissue

The scoped operator revoke endpoint also accepts `action: "reissue"`. It ends the
old lease, confirms the end and creates a replacement on the same license for the
same allocation's lead. The replacement allocation links to the old allocation.
The result never includes the replacement code. Delivery is
`pending_owner_approval`; this action does not send email.

A dry run is the default. It reports whether the current lease is attributable,
a masked license ID, the proposed duration and that the device must re-claim.
Execute only with `dryRun: false` and an operator-scoped credential. Execution
requires `NODEHUB_LICENSE_PASS_REISSUE_ENABLED=1` (default off),
`NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED=1`,
`NODEHUB_LICENSE_PASS_REVOKE_ENABLED=1`, `NODEHUB_LICENSE_PASS_ISSUING=1`,
`NODEHUB_LICENSE_PASS_SCALABLE_ENABLED=1` and `UNETWORK_LIVE_MUTATIONS=1`;
the issuing freeze and existing ownership and policy checks also apply.

The same client and credential file documented in [operator-revoke-api.md](operator-revoke-api.md)
support reissue:

```sh
node scripts/operator-revoke.mjs --reissue --lead <lead-id> --reason ADMIN --idempotency-key <preview-key>
node scripts/operator-revoke.mjs --reissue --lead <lead-id> --reason ADMIN --idempotency-key <execution-key> --execute
```

`--license <license-id>` can replace `--lead <lead-id>`. Use separate preview and
execution keys because a preview result is replayed for its key; retry an
uncertain execution with its original key. The exit codes are 0 for `reissued`,
2 for `dry_run`, 3 for `unknown_retry`, 4 for `refused`, and 5 for client errors.

`unknown_retry` means the provider outcome or local settlement is uncertain.
The same key resumes from the recorded phase without sending a second end or
create. An uncertain or refused create stays quarantined. An end that definitely
was not dispatched requires administrative recovery. The previous code's
rejection remains `old_code_rejection: "unverified"`; the device must re-claim
with the new code after approved delivery.

Migration `0060_license_pass_reissue.sql` has not been applied. When sibling PR
#173 is integrated, every reconcile path must skip `reissuing`, including after
its lock deadline. Only the same reissue operation or explicit administrative
recovery may resume it. Do not merge or deploy without owner approval.
