/** Reissue is available only after the deployment explicitly enables it. */
export function licensePassReissueEnabledFromEnv(env = {}) {
  return env?.NODEHUB_LICENSE_PASS_REISSUE_ENABLED === "1";
}
