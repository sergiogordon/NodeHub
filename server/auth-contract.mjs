/**
 * Production-readiness evidence and shared subject-boundary checks.
 * This research register does not enable routes. The separate wallet-session
 * broker is usable only in explicitly selected loopback integration mode.
 */

export const AUTH_CONTRACT_REQUIREMENTS = Object.freeze([
  "challenge_issuance_verified",
  "web3_exchange_capture",
  "siwe_nonce_and_replay_verified",
  "domain_uri_binding_verified",
  "chain_policy_verified",
  "signature_wallet_types_verified",
  "captcha_policy_verified",
  "access_token_scheme_verified",
  "token_expiry_verified",
  "refresh_rotation_verified",
  "logout_revocation_verified",
  "session_subject_binding_verified",
  "bridge_access_policy_verified",
  "auth_transport_policy_verified",
  "session_cookie_design_approved",
]);

// Evidence observed in the controlled provider-audience live canary and the
// authenticated read acceptance run. This is an audit register only: it does
// not enable upstream routes, approve production hosting, or authorize writes.
// The remaining gaps deliberately keep the production auth contract closed.
export const OBSERVED_AUTH_EVIDENCE = Object.freeze({
  challenge_issuance_verified: true,
  web3_exchange_capture: true,
  siwe_nonce_and_replay_verified: false,
  domain_uri_binding_verified: true,
  chain_policy_verified: true,
  signature_wallet_types_verified: false,
  captcha_policy_verified: false,
  access_token_scheme_verified: true,
  token_expiry_verified: true,
  refresh_rotation_verified: true,
  logout_revocation_verified: true,
  session_subject_binding_verified: true,
  bridge_access_policy_verified: true,
  auth_transport_policy_verified: false,
  session_cookie_design_approved: false,
});

const EVM_WALLET_ADDRESS = /^0x[a-fA-F0-9]{40}$/;

export class AuthContractError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "AuthContractError";
    this.code = code;
    Object.assign(this, details);
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function authContractStatus(evidence = {}) {
  const source = isObject(evidence) ? evidence : {};
  const missing = AUTH_CONTRACT_REQUIREMENTS.filter((key) => source[key] !== true);
  return Object.freeze({
    verified: missing.length === 0,
    missing: Object.freeze(missing),
  });
}

export function assertAuthContractReady(evidence = {}) {
  const status = authContractStatus(evidence);
  if (!status.verified) {
    throw new AuthContractError("AUTH_CONTRACT_UNVERIFIED", { missing: status.missing });
  }
  return status;
}

export function normalizeWalletAddress(address) {
  if (typeof address !== "string" || !EVM_WALLET_ADDRESS.test(address)) {
    throw new AuthContractError("SESSION_WALLET_INVALID");
  }
  return address.toLowerCase();
}

export function assertSessionSubject(session) {
  if (!isObject(session) || !requiredText(session.subjectId)) {
    throw new AuthContractError("SESSION_SUBJECT_INVALID");
  }

  let walletAddress = null;
  if (session.walletAddress !== undefined && session.walletAddress !== null) {
    walletAddress = normalizeWalletAddress(session.walletAddress);
  }

  return Object.freeze({
    subjectId: session.subjectId.trim(),
    walletAddress,
  });
}

export function deriveOwnerFromSession(session) {
  const subject = assertSessionSubject(session);
  if (!subject.walletAddress) throw new AuthContractError("SESSION_OWNER_UNAVAILABLE");
  return subject.walletAddress;
}

export function assertSubjectMatches(session, resource) {
  const subject = assertSessionSubject(session);
  if (!isObject(resource) || !requiredText(resource.subjectId)) {
    throw new AuthContractError("SESSION_SUBJECT_BINDING_UNVERIFIED");
  }

  if (resource.subjectId.trim() !== subject.subjectId) {
    throw new AuthContractError("SESSION_SUBJECT_MISMATCH");
  }

  // When the session carries a wallet, the resource must present a matching
  // walletAddress. Omitting the field used to skip the check and fail open.
  if (subject.walletAddress) {
    if (resource.walletAddress === undefined || resource.walletAddress === null) {
      throw new AuthContractError("SESSION_SUBJECT_MISMATCH");
    }
    if (normalizeWalletAddress(resource.walletAddress) !== subject.walletAddress) {
      throw new AuthContractError("SESSION_SUBJECT_MISMATCH");
    }
  }

  return true;
}
