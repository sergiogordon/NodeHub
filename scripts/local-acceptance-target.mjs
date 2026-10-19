/**
 * Validate the logical URL used by the local Miniflare acceptance harness.
 *
 * This helper is deliberately loopback-only. `dispatchFetch()` sends requests
 * to the in-process Worker using this URL as its logical origin; it does not
 * resolve or connect to the hostname. Remote URLs, including the old staging
 * and production origins, are rejected before the harness is loaded.
 */
export const LOCAL_ACCEPTANCE_BASE_URL = "http://127.0.0.1:8787";

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  const octets = host.split(".");
  return octets.length === 4
    && octets.every(value => /^(?:0|[1-9]\d{0,2})$/.test(value) && Number(value) <= 255)
    && Number(octets[0]) === 127;
}

export function acceptanceBaseUrl(envBaseUrl, positionalBaseUrl) {
  const value = envBaseUrl ?? positionalBaseUrl ?? LOCAL_ACCEPTANCE_BASE_URL;
  let parsed;
  try { parsed = new URL(value); }
  catch { throw new Error("ACCEPT_LOCAL_LOOPBACK_ONLY"); }
  const port = Number(parsed.port);
  if (parsed.protocol !== "http:" || !isLoopbackHostname(parsed.hostname)
    || !Number.isInteger(port) || port < 1024 || port > 65535
    || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("ACCEPT_LOCAL_LOOPBACK_ONLY");
  }
  return parsed.origin;
}
