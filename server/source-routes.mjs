/**
 * Source-only route inventory extracted from the current portal bundle.
 *
 * These names are useful for completeness and threat modeling, but they are
 * not live captures. Every entry is disabled and has no response validator.
 * They must not be generically proxied. Alias editing has a separate bounded
 * command adapter in license-alias.mjs with source-verified request semantics,
 * confirmation and owned readback; its live acceptance is recorded separately.
 * All other mutations still require request, ownership and effect validation.
 */

function sourceRoute(origin, path, mutation) {
  return Object.freeze({
    origin,
    path,
    method: "POST",
    enabled: false,
    safety: mutation ? "write-unknown" : "read-observed",
    requestShape: mutation ? "Source-observed only; mutation body and side effects are not captured" : "Source-observed only; exact request body is not captured",
    responseShape: mutation ? "Source-observed mutation; response, idempotency, and authorization are unknown" : "Source-observed only; complete response schema and authorization are unknown",
  });
}

function rpcRoute(name, mutation = false) {
  return sourceRoute("api", `/rest/v1/rpc/${name}`, mutation);
}

function functionRoute(name, mutation = false) {
  return sourceRoute("api", `/functions/v1/${name}`, mutation);
}

const rpcReads = [
  ["cli.task.admin-calls", "cli_task_admin_get_calls"],
  ["cli.task.admin-calls-summary", "cli_task_admin_get_calls_summary"],
  ["cli.task.admin-enrollments", "cli_task_admin_get_enrollments"],
  ["cli.task.device-state", "cli_task_get_device_state"],
  ["cli.task.user-enrollments", "cli_task_get_user_enrollments"],
  ["email.canonical-claimed", "email_canonical_claimed_for_self"],
  ["license.analytics-by-licenses", "license_analytics_get_by_licenses"],
  ["license.groups-single", "license_get_groups"],
  ["license.owner-contact", "license_owner_contact_get"],
  ["licenses.ban-ids", "licenses_get_ban_ids"],
  ["licenses.ban-licenses", "licenses_get_ban_licenses"],
  ["licenses.by-ids", "licenses_get_by_ids"],
  ["licenses.marketplace", "licenses_get_marketplace_licenses"],
  ["messaging.mass-recipients", "messaging_mass_message_recipients_get"],
  ["news.feed", "news_get_feed"],
  ["news.post", "news_get_post"],
  ["rewards.available-bank-withdrawal", "rewards_compute_available_bank_withdrawal"],
  ["settings.communication-preferences", "communication_prefs_get"],
  ["survey.sessions", "survey_get_sessions"],
];

// October 6 public bundle audit observed these U-Grid names. Conservatively
// classify every new entry as write-unknown until request/effect captures exist.
// They are inventory only: no adapter, enabled route or contract is added.
const rpcMutations = [
  // Bundle literals only. Neither call has a verified contract.
  ["license.group-members.move", "license_group_members_move"],
  ["statistics.license-uptime-7d", "statistics_license_uptime_7d"],
  // Public portal bundle audit, 2026-10-13. No live calls or authority inferred.
  ["invoice.profile-get", "invoice_profile_get"],
  ["invoice.profile-save", "invoice_profile_save"],
  ["invoice.for-withdrawal", "invoices_for_withdrawal"],
  ["invoice.regenerate", "invoices_regenerate"],
  ["ugrid.summary", "ugrid_summary"],
  ["ugrid.list", "ugrid_list"],
  ["ugrid.enrolment-end", "ugrid_enrolment_end"],
  ["bank.account-save", "bank_account_save"],
  ["cli.task.pause", "cli_task_pause"],
  ["cli.task.resume", "cli_task_resume"],
  ["cli.task.unenroll", "cli_task_unenroll"],
  ["settings.communication-preferences-save", "communication_pref_set"],
  ["lease.extension.approve", "lease_extension_approve"],
  ["lease.extension.bulk-extend", "lease_extension_bulk_extend"],
  ["lease.extension.cancel", "lease_extension_cancel"],
  ["lease.extension.decline", "lease_extension_decline"],
  ["lease.extension.extend", "lease_extension_extend"],
  ["license-pass.extension.extend", "lease_extension_extend"],
  ["license-pass.extension.bulk-extend", "lease_extension_bulk_extend"],
  ["lease.extension.request", "lease_extension_request"],
  ["license.group-members.add-bulk", "license_group_members_add_bulk"],
  ["license.group-members.toggle", "license_group_members_toggle"],
  ["license.groups-create", "license_groups_create"],
  ["license.groups-delete", "license_groups_delete"],
  ["license.groups-update", "license_groups_update"],
  ["licenses.activate", "licenses_activate_license"],
  ["licenses.ban", "licenses_ban_ulo"],
  ["licenses.bulk-create-leases", "licenses_bulk_create_license_leases"],
  ["licenses.bulk-end-leases", "licenses_bulk_end_license_leases"],
  ["licenses.bulk-save-settings", "licenses_bulk_save_license_settings"],
  ["licenses.create-device-binding", "licenses_create_license_device_binding"],
  ["licenses.create-lease", "licenses_create_license_lease"],
  ["licenses.delete-settings", "licenses_delete_license_settings"],
  ["licenses.end-device-bindings", "licenses_end_license_device_bindings"],
  ["licenses.end-lease", "licenses_end_license_lease"],
  ["licenses.save-settings", "licenses_save_license_settings"],
  ["licenses.bulk-unban", "licenses_bulk_unban_ulo"],
  ["licenses.unban", "licenses_unban_ulo"],
  ["licenses.update-alias", "licenses_update_license_alias"],
  ["messaging.conversation-block", "messaging_conversation_block"],
  ["messaging.conversation-mark-read", "messaging_conversation_mark_read"],
  ["messaging.opt-in-set", "messaging_opt_in_set"],
  ["notifications.push-register", "register_device_push_notification_token"],
  ["notifications.push-deregister", "deregister_device_push_notification_tokens"],
  ["sms.task.pause", "sms_task_pause"],
  ["sms.task.resume", "sms_task_resume"],
  ["user.contacts-save", "user_contacts_save"],
  // Public portal bundle audit, 2026-11-28 (Verify run 46188580835). Protocol
  // forwarding names. Even get_state/get_current are classed write-unknown
  // because no request or effect capture exists. Inventory only: no adapter,
  // enabled route, proxy or contract. Opt-in/pause/resume/accept/decline change
  // account state and must never be called without a reviewed command adapter.
  ["protocol-forwarding.get-state", "protocol_forwarding_get_state"],
  ["protocol-forwarding.opt-in", "protocol_forwarding_opt_in"],
  ["protocol-forwarding.pause", "protocol_forwarding_pause"],
  ["protocol-forwarding.resume", "protocol_forwarding_resume"],
  ["protocol-forwarding.get-current", "protocol_forwarding_get_current"],
  ["protocol-forwarding.accept", "protocol_forwarding_accept"],
  ["protocol-forwarding.decline", "protocol_forwarding_decline"],
];

const functionReads = [
  ["cli.task.matches", "survey_task_get_matches"],
  ["email.validate", "email_validate"],
  ["exports.licenses", "export_licenses"],
  ["geolocation", "geolocation"],
  ["license.groups-by-id", "license_groups_get_by_id"],
  ["license.holder-last-seen", "license_holder_last_seen"],
];

const functionMutations = [
  ["ugrid.enrol", "ugrid_enrol"],
  ["cli.task.enroll", "cli_task_enroll"],
  ["cli.task.verify-call", "cli_task_verify_call"],
  ["cli.task.verify-phone", "cli_task_verify_phone_number"],
  ["license.activation-credits-purchase", "license_activation_credits_purchase"],
  ["licenses.claim-lease", "licenses_claim_lease"],
  ["licenses.claim-marketplace", "licenses_claim_marketplace"],
  ["merge-account", "merge_account"],
  ["messaging.mass-send", "messaging_mass_message_send"],
  ["messaging.send", "messaging_send_message"],
  ["sms.task.verify-message", "sms_task_verify_message"],
  ["support.submit-ticket", "submit_support_ticket"],
  ["survey.task.start-session", "survey_task_start_session"],
  ["withdrawal.quote-bank", "withdrawal_quote_bank"],
  // Public portal bundle audit, 2026-11-28. Inventory only; see rpcMutations.
  ["protocol-forwarding.offer-share", "protocol_forwarding_offer_share"],
  ["protocol-forwarding.report", "protocol_forwarding_report"],
];

const sourceOnlyRoutes = Object.fromEntries([
  ...rpcReads.map(([id, name]) => [id, rpcRoute(name)]),
  ...rpcMutations.map(([id, name]) => [id, rpcRoute(name, true)]),
  ...functionReads.map(([id, name]) => [id, functionRoute(name)]),
  ...functionMutations.map(([id, name]) => [id, functionRoute(name, true)]),
]);

// The current portal bundle exposes the exact batch-analytics request, but
// never calls this method from the captured UI flow. Preserve that useful
// discovery without implying that the result is safe to use for history.
sourceOnlyRoutes["license.analytics-by-licenses"] = Object.freeze({
  ...sourceOnlyRoutes["license.analytics-by-licenses"],
  requestShape: "{ p_license_ids: string[], p_since: ISO date } (source-observed)",
  responseShape: "Unknown RPC result; the bundle returns data ?? [] without a client-side projection or shape guard. Ownership, ordering, date coverage, and reward/uptime semantics remain unknown",
});

// The current portal bundle gives the single-license messaging write an
// exact body. Keep the route source-only until an explicit NodeHub command
// adapter performs ownership checks and verified readback.
sourceOnlyRoutes["messaging.send"] = Object.freeze({
  ...sourceOnlyRoutes["messaging.send"],
  requestShape: "{ leaseId, body } (source-observed; body is trimmed and capped at 5000 characters by the portal)",
  responseShape: "{ message: { id, conversationId?, body, sentAt, senderUserId, readAt? } } (source-observed; provider error, idempotency, and subject semantics remain unverified)",
});

// The current portal bundle gives the single-license lease create an exact
// body, and its "Generate Lease" control saves future defaults before it calls
// this RPC. PR #15 also verified the live UI effect on a safe test license and
// the selected-license readback. Keep this generic route source-only: the
// returned record exists (the portal throws "No data returned" on an empty
// payload), but its schema is not promoted; the narrow internal adapter uses
// get_lease_id_by_license as the authority instead.
sourceOnlyRoutes["licenses.create-lease"] = Object.freeze({
  ...sourceOnlyRoutes["licenses.create-lease"],
  requestShape: "{ durationMonths, licenseId, minUptimePercentage, sharePercentage } (source-observed; portal control bounds are 1-12 months and 0-100 for share/uptime, and turning marketplace visibility on clamps the share to at least 50)",
  responseShape: "Non-empty lease RPC data is required (the portal throws \"No data returned\" when empty); the record fields are not promoted. Live UI state and the selected-license get_lease_id_by_license readback are verified separately. The portal saves future defaults first with licenses_save_license_settings and aborts the create when that call fails",
});

export const SOURCE_ONLY_UPSTREAM_ROUTES = Object.freeze(sourceOnlyRoutes);
