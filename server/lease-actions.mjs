/**
 * Explicit policy for the lease mutations that the shipped portal references.
 *
 * These are not enabled routes. They are a typed inventory of the only
 * planned command shapes so a future adapter cannot silently become a generic
 * RPC proxy. Every command needs an action-time confirmation, a fresh owned
 * read, and post-write readback before live enablement.
 */

function command(value) {
  return Object.freeze({
    ...value,
    bodyKeys: Object.freeze([...value.bodyKeys]),
    confirmationRequired: true,
    readbackRequired: true,
    liveAccepted: false,
  });
}

export const LEASE_WRITE_COMMANDS = Object.freeze([
  command({
    id: "licenses.end-lease",
    path: "/rest/v1/rpc/licenses_end_license_lease",
    method: "POST",
    bodyKeys: ["licenseId"],
    effect: "Ends the selected license lease; holder access and earnings consequences are unverified.",
  }),
  command({
    id: "lease.extension.extend",
    path: "/rest/v1/rpc/lease_extension_extend",
    method: "POST",
    bodyKeys: ["p_licenseId", "p_durationMonths"],
    effect: "Directly extends the selected lease; role and request-state rules are unverified.",
    durationMonths: { min: 1, max: 12 },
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
