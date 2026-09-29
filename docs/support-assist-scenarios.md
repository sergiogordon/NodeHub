# Synthetic support scenarios

Run `node scripts/support-assist-scenarios.mjs` with Node 24+ to reproduce these service-level checks. Synthetic wording does not measure the live Luna model.

## greeting

Availability: generated; delivery: manual_send; review: operator_review, optional_judge_unavailable; reason: none.

> Hi!

## followup

Availability: generated; delivery: manual_send; review: operator_review, optional_judge_unavailable; reason: none.

> Thanks for following up. I can see we already shared troubleshooting guidance in this conversation. Please tell me what changed after that step so I can help with the next check. Regards, Serg

## low-rewards

Availability: generated; delivery: manual_send; review: operator_review, optional_judge_unavailable; reason: none.

> I understand why the low rewards are frustrating. Unetwork rewards vary with available tasks, uptime, location, carrier, and review, so I cannot promise an amount or treat the node owner's earnings as your share. Please keep the app active and check for available tasks. CCV also has a $5 early adopter match after at least 5 UP and approved proof, but I cannot confirm your eligibility or payment from this record. Regards, Serg

## withdrawal

Availability: generated; delivery: manual_send; review: operator_review, optional_judge_unavailable, escalation; reason: none.

> I'm sorry you're having trouble with the withdrawal. Unetwork needs to check the account transaction. Please email support@unetwork.io from your registered Unetwork address and refer to verified license ID license-synthetic-1. You can include any relevant transaction details that support has not already received. Regards, Serg

## historical

Availability: generated; delivery: prohibited; review: operator_review, historical_conversation, optional_judge_unavailable; reason: none.

> I understand the node went offline. Please check that the Unetwork app is connected, the license remains bound, and background operation is allowed. If it still shows offline, email support@unetwork.io from your registered account address and include verified license ID license-synthetic-1 with a screenshot of the current status. Regards, Serg

## unavailable-judge

Availability: generated; delivery: manual_send; review: operator_review, optional_judge_unavailable; reason: none.

> I understand the node went offline. Please check that the Unetwork app is connected, the license remains bound, and background operation is allowed. If it still shows offline, email support@unetwork.io from your registered account address and include verified license ID license-synthetic-1 with a screenshot of the current status. Regards, Serg

## copy-only

Availability: generated; delivery: copy_only; review: operator_review, optional_judge_unavailable; reason: none.

> I understand the node went offline. Please check that the Unetwork app is connected, the license remains bound, and background operation is allowed. If it still shows offline, email support@unetwork.io from your registered account address and include verified license ID license-synthetic-1 with a screenshot of the current status. Regards, Serg

## missing-model

Availability: unavailable; delivery: prohibited; review: optional_judge_unavailable; reason: MODEL_CREDENTIALS_MISSING.

## already-answered

Availability: no_reply; delivery: prohibited; review: none; reason: none.

Approval-rate gate: unmeasured. No approved historical conversation/reply examples were supplied.
