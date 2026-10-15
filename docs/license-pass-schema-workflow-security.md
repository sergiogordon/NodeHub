# License Pass schema workflow trust boundary

The schema workflow handles Cloudflare credentials, so it must run only from
the trusted `main` ref. It now checks out `main`, requires the reviewed SHA to
equal that checked-out `HEAD`, and declares the `license-pass-schema`
environment. The dispatch job is skipped for other refs.

Those source guards are defense in depth; they cannot protect secrets from a
modified workflow file on an untrusted ref. Before anyone dispatches this
workflow, configure the `license-pass-schema` environment to allow deployments
from `main` only, store the two Cloudflare credentials only as environment
secrets, remove any repository-level copies, and protect `main`. This task made
no GitHub settings or credential changes and did not dispatch the workflow.
Until a read-only settings audit confirms those controls, treat the
secret-bearing workflow as unavailable.

The `expected_head` input is data only. The workflow never checks out or runs
scripts from that input. The value must match the trusted `main` checkout; a
reviewed candidate must land on `main` before the workflow can inspect it.
