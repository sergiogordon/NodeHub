// License Pass admin tools are unavailable unless explicitly enabled.
// Routes using this flag must also require the existing owner session and
// verify ownership of the selected license; the flag is not authorization.
export function licensePassAdminToolsEnabledFromEnv(env = {}) {
  return env?.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED === "1";
}
