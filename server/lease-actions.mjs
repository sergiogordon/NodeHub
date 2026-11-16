/**
 * Explicit policy for the lease mutations that the shipped portal references.
 *
 * These are not generic enabled routes. They are a typed inventory of the
 * bounded commands the lease-action adapter may submit. Each live path needs
 * an action-time confirmation, a fresh owned read, and post-write readback.
 */

function command(value) {
  return Object.freeze({
    ...value,
    bodyKeys: Object.freeze([...value.bodyKeys]),
    confirmationRequired: true,
    readbackRequired: true,
    // Every command defaults to review-only. A command is accepted for live
    // submission only by setting `liveAccepted: true` on its own entry below,
    // as part of a reviewed change, and only when the deployment also opts in
    // with `UNETWORK_LIVE_MUTATIONS=1`.
    liveAccepted: value.liveAccepted === true,
  });
}

export const LEASE_WRITE_COMMANDS = Object.freeze([
  command({
    id: "licenses.end-lease",
    path: "/rest/v1/rpc/licenses_end_license_lease",
    method: "POST",
    bodyKeys: ["licenseId"],
    // The portal's REVOKE LEASE control (owner role) posts this single-license
    // body after an irreversible checkbox, then refetches the license list.
    // An `isLeased === false` list field alone does not prove that the lease
    // ended: an unclaimed lease may also have that value. Holder access and
    // earnings consequences are unverified.
    effect: "Ends the selected license lease; holder access and earnings consequences are unverified.",
    liveAccepted: true,
  }),
  command({
    id: "lease.extension.extend",
    path: "/rest/v1/rpc/lease_extension_extend",
    method: "POST",
    bodyKeys: ["p_licenseId", "p_durationMonths"],
    effect: "Directly extends the selected active lease; provider price is not reported and additional side effects remain unverified.",
    durationMonths: { min: 1, max: 12 },
    // Read-only inspection of the live provider client and the owner-facing
    // Extend Lease modal confirmed this exact RPC/body, direct action, and
    // 1-12 month range. NodeHub requires the wallet owner to recheck price and
    // terms at confirmation because the provider surface does not quote a
    // price; this gate does not assert free operation or unknown RLS behavior.
    liveAccepted: true,
  }),
  // License Pass extensions are distinct from the existing account command:
  // their effects on issued passes have not been validated.
  command({
    id: "license-pass.extension.extend",
    path: "/rest/v1/rpc/lease_extension_extend",
    method: "POST",
    bodyKeys: ["p_licenseId", "p_durationMonths"],
    effect: "Review only; in-place extension of an issued pass is unverified.",
  }),
  command({
    id: "license-pass.extension.bulk-extend",
    path: "/rest/v1/rpc/lease_extension_bulk_extend",
    method: "POST",
    bodyKeys: ["licenseIds", "durationMonths"],
    effect: "Review only; bulk extension of issued passes is unverified.",
  }),
  command({
    id: "lease.extension.request",
    path: "/rest/v1/rpc/lease_extension_request",
    method: "POST",
    bodyKeys: ["p_licenseId", "p_durationMonths"],
    effect: "Creates an extension request; approval, cancellation, and notification semantics are unverified.",
    durationMonths: { min: 1, max: 12 },
  }),
  command({
    id: "lease.extension.approve",
    path: "/rest/v1/rpc/lease_extension_approve",
    method: "POST",
    bodyKeys: ["requestId"],
    effect: "Approves an extension request; actor role, ownership, and resulting lease term are unverified.",
  }),
  command({
    id: "lease.extension.decline",
    path: "/rest/v1/rpc/lease_extension_decline",
    method: "POST",
    bodyKeys: ["requestId"],
    effect: "Declines an extension request; actor role and notification semantics are unverified.",
  }),
  command({
    id: "lease.extension.cancel",
    path: "/rest/v1/rpc/lease_extension_cancel",
    method: "POST",
    bodyKeys: ["requestId"],
    effect: "Cancels an extension request; actor role and request-state rules are unverified.",
  }),
  command({
    id: "licenses.save-settings",
    path: "/rest/v1/rpc/licenses_save_license_settings",
    method: "POST",
    bodyKeys: [
      "leaseDefaultDurationMonths",
      "leaseDefaultMinUptimePercentage",
      "leaseDefaultSharePercentage",
      "licenseId",
      "marketplaceOn",
    ],
    effect: "Changes future lease defaults and marketplace visibility; whether active terms change is unverified.",
    // Source-controlled approval (2026-09-22). The settings body is
    // source-observed, the preview re-reads the selected record, and the
    // confirmation makes exactly one attempt followed by a fresh owned
    // readback that must match every requested field. It is labeled as future
    // lease defaults and marketplace visibility, never as a change to an
    // already-active lease's agreed terms.
    liveAccepted: true,
  }),
  command({
    id: "licenses.delete-settings",
    path: "/rest/v1/rpc/licenses_delete_license_settings",
    method: "POST",
    bodyKeys: ["licenseId"],
    effect: "Resets selected-license lease settings to wallet defaults; active-lease impact is unverified.",
  }),
]);

export function getLeaseWriteCommand(id) {
  return LEASE_WRITE_COMMANDS.find(commandDefinition => commandDefinition.id === id) ?? null;
}
