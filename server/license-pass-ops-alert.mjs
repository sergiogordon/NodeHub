// Best-effort per-isolate deduplication; no durable delivery guarantee.
const sent = new Map();
const HOUR = 60 * 60 * 1000;
const kinds = new Set(["quarantined_uncertain", "foreign_lease", "adopted_pending_admin"]);
const reasons = new Set(["UNCERTAIN_CREATE", "COOLDOWN_UNCONFIRMED", "FOREIGN_LEASE", "ADOPTED_PENDING_ADMIN"]);

export function createLicensePassOpsAlert({ env = {}, fetchImpl = globalThis.fetch, now = () => Date.now(), timeoutMs = 5000 } = {}) {
  return async ({ kind, entry, reason }) => {
    const url = typeof env.NODEHUB_OPS_ALERT_WEBHOOK_URL === "string" ? env.NODEHUB_OPS_ALERT_WEBHOOK_URL.trim() : "";
    const key = typeof env.NODEHUB_OPS_ALERT_WEBHOOK_KEY === "string" ? env.NODEHUB_OPS_ALERT_WEBHOOK_KEY.trim() : "";
    if (!url || !key) return;
    try {
      if (!kinds.has(kind) || !/^lpe_[a-f0-9]{32}$/.test(entry?.entryId ?? "")) return;
      const time = now();
      const dedupe = `${kind}:${entry.entryId}`;
      if (sent.has(dedupe) && time - sent.get(dedupe) < HOUR) return;
      for (const [id, at] of sent) if (time - at >= HOUR) sent.delete(id);
      sent.set(dedupe, time);
      if (sent.size > 1000) sent.delete(sent.keys().next().value);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(entry.licenseId ?? "")));
      const licenseRef = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const payload = {
        event: "license_pass_ops_alert", created_at: new Date(time).toISOString(), kind, count: 1,
        lead_ids: [], error_codes: reasons.has(reason) ? [{ code: reason, count: 1 }] : [],
        self_check_reason: null, self_check_error: null, source: "nodehub",
        license_ref_hash: licenseRef, entry_id: entry.entryId,
        allocation_id: /^lpa_[a-f0-9]{32}$/.test(entry.allocationId ?? "") ? entry.allocationId : null,
      };
      const controller = new AbortController();
      let timer;
      try {
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("timeout")); }, timeoutMs); });
        const response = await Promise.race([fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(payload), signal: controller.signal, redirect: "manual" }), timeout]);
        if (!response.ok || (response.status >= 300 && response.status < 400)) console.warn("LICENSE_PASS_OPS_ALERT_HTTP_FAILURE");
        if (response.body) void response.body.cancel().catch(() => {});
      } finally { clearTimeout(timer); }
    } catch { console.warn("LICENSE_PASS_OPS_ALERT_SEND_FAILURE"); }
  };
}
