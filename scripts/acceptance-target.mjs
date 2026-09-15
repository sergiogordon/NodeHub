/**
 * Which origin `scripts/cloudflare-acceptance.mjs` drives, and where it keeps
 * the cookie jar it resumes.
 *
 * The target decides both, and getting it wrong is not a cosmetic problem: a
 * run that appears to name the staging origin but resolves to production
 * provisions a real tenant in production. So an explicit `ACCEPT_BASE_URL`
 * wins, a positional argument (`npm run cf:accept -- <url>`) is honoured when
 * the variable is absent, and the production origin is only the last resort.
 *
 * Every trailing slash is stripped, not just one: the run appends its request
 * paths to this value, so `https://host//` has to resolve to `https://host` or
 * every request it builds carries a doubled slash.
 *
 * The state file is then named for the resolved hostname, because the resume
 * phase ends by signing the session out: a staging run that wrote the file a
 * production run resumes from would read back as a failed redeploy.
 */
export const PRODUCTION_BASE_URL = "https://nodehub.nodehub-uno.workers.dev";

export function acceptanceBaseUrl(envBaseUrl, positionalBaseUrl) {
  return (envBaseUrl ?? positionalBaseUrl ?? PRODUCTION_BASE_URL).replace(/\/+$/, "");
}

export function acceptanceStateFile(baseUrl, override) {
  return override ?? `/tmp/nodehub-acceptance-${new URL(baseUrl).hostname}.json`;
}
