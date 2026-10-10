// Loopback synthetic UI harness. No provider credentials, paid calls or sends.
import { createServer } from "node:http";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
const origin = "http://127.0.0.1:5198";
const bff = createBffServer({ env: {}, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [origin] } });
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
const bffOrigin = `http://127.0.0.1:${bff.address().port}`;
let reads = 0, previews = 0, fail = false, empty = false, delay = false, release;
const vite = await createViteServer({ server: { middlewareMode: true, proxy: { "/api": { target: bffOrigin, changeOrigin: false } } } });
const ui = createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  const json = data => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  if (url.pathname === "/__qa/state") return json({ reads, previews, fail, empty, delay, pending: Boolean(release), sends: 0, paid: 0 });
  if (url.pathname === "/__qa/fail") { fail = url.searchParams.get("on") !== "0"; return json({ fail }); }
  if (url.pathname === "/__qa/empty") { empty = url.searchParams.get("on") !== "0"; return json({ empty }); }
  if (url.pathname === "/__qa/delay") { delay = true; return json({ delay }); }
  if (url.pathname === "/__qa/release") { release?.(); release = null; return json({ ok: true }); }
  if (url.pathname === "/api/licenses/messaging/broadcast/audience") {
    reads++;
    const response = await fetch(bffOrigin + req.url);
    const value = await response.json();
    if (delay) { delay = false; await new Promise(resolve => { release = resolve; }); }
    if (fail) { res.writeHead(403, { "content-type": "text/html" }); res.end("Sorry, you have been blocked"); return; }
    if (empty && value.data) {
      const data = value.data, count = data.audience.checkedLicenses;
      data.recipients = []; data.sample = [];
      data.excluded = Array.from({ length: count }, (_, index) => ({ licenseId: `empty-${index}`, alias: null, reason: "THEIR_OPT_IN_REQUIRED" }));
      Object.assign(data.audience, { eligibleLicenses: 0, eligibleUlos: 0, excludedLicenses: count });
      Object.assign(data.counts, { eligible: 0, excluded: data.counts.totalLicenses });
      data.exclusions = [{ reason: "THEIR_OPT_IN_REQUIRED", count }];
    }
    return json(value);
  }
  if (url.pathname === "/api/licenses/messaging/broadcast/preview") previews++;
  if (url.pathname === "/") {
    const html = await vite.transformIndexHtml("/", `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1" /></head><body><div id="root"></div><script type="module">
import React from 'react'; import { createRoot } from 'react-dom/client';
import { MessageBroadcastPanel } from '/src/components/messages-broadcast.tsx';
import '/src/index.css';
const onUnauthorized=()=>{};createRoot(document.getElementById('root')).render(React.createElement(MessageBroadcastPanel,{identity:'synthetic-owner',revision:1,onUnauthorized,onClose:()=>{}}));
</script></body></html>`);
    res.writeHead(200, { "content-type": "text/html" }); res.end(html); return;
  }
  vite.middlewares(req, res, () => { res.writeHead(404); res.end(); });
});
await new Promise(resolve => ui.listen(5198, "127.0.0.1", resolve));
console.log(`Synthetic broadcast UI: ${origin}`);
const close = async () => { await vite.close(); ui.close(); bff.close(); };
process.on("SIGINT", close); process.on("SIGTERM", close);
