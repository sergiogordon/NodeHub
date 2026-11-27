/**
 * Alerts for background automation that failed with nobody watching: a cron run
 * that threw, or a queue message that ran out of retries and was dead-lettered.
 *
 * Every alert is first a structured `nodehub_automation_alert` log line, which a
 * Vercel log alert or drain can match on. When `NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL`
 * (https only) is set, the same small JSON body is also POSTed there, with
 * `Authorization: Bearer <NODEHUB_AUTOMATION_ALERT_WEBHOOK_KEY>` when that key is
 * set. Nothing is sent when the URL is unset, so this is off until it is configured.
 *
 * Sends are best effort and deduplicated per kind and code for one hour within an
 * instance, so a cron failing every 15 minutes is one alert an hour, not four.
 * Bodies carry only the kind, a sanitized code and a count: no ids, tokens or
 * customer data.
 */
const HOUR = 60 * 60 * 1000;
const KINDS = new Set(["cron_failed", "queue_dead_lettered", "queue_dead_letter_failed"]);
const CODE = /^[A-Z0-9_:-]{1,96}$/;

export function createAutomationAlert({ env = {}, fetchImpl = globalThis.fetch, log = console.error, now = () => Date.now(), timeoutMs = 5000 } = {}) {
  const sent = new Map();
  return async function alert({ kind, code } = {}) {
    try {
      if (!KINDS.has(kind)) return false;
      const safeCode = CODE.test(code ?? "") ? code : "UNKNOWN";
      const time = now();
      const dedupe = `${kind}:${safeCode}`;
      const previous = sent.get(dedupe);
      if (previous && time - previous.at < HOUR) { previous.suppressed += 1; return false; }
      const suppressed = previous?.suppressed ?? 0;
      sent.set(dedupe, { at: time, suppressed: 0 });
      if (sent.size > 100) sent.delete(sent.keys().next().value);
      const body = { event: "nodehub_automation_alert", kind, code: safeCode, created_at: new Date(time).toISOString(), suppressed_since_last: suppressed, source: "nodehub", ...(env.VERCEL_DEPLOYMENT_ID ? { deployment_id: String(env.VERCEL_DEPLOYMENT_ID).slice(0, 64) } : {}) };
      log(JSON.stringify(body));
      const url = typeof env.NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL === "string" ? env.NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL.trim() : "";
      if (!url || typeof fetchImpl !== "function") return true;
      let target;
      try { target = new URL(url); } catch { log(JSON.stringify({ event: "automation_alert_webhook_invalid" })); return true; }
      if (target.protocol !== "https:") { log(JSON.stringify({ event: "automation_alert_webhook_invalid" })); return true; }
      const key = typeof env.NODEHUB_AUTOMATION_ALERT_WEBHOOK_KEY === "string" ? env.NODEHUB_AUTOMATION_ALERT_WEBHOOK_KEY.trim() : "";
      const response = await fetchImpl(target.href, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) log(JSON.stringify({ event: "automation_alert_webhook_failed", status: response.status }));
      if (response.body) void response.body.cancel().catch(() => {});
      return true;
    } catch {
      log(JSON.stringify({ event: "automation_alert_webhook_failed" }));
      return false;
    }
  };
}
