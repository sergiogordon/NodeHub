// Keep the browser and fixture API on the same loopback origin, including
// DELETE /api/demo/session. An external Next rewrite changes the Host header.
import { createServer } from "node:http";
import next from "next";
import { createBffRequestHandler } from "../server/bff.mjs";

const hostname = "127.0.0.1";
const port = 3100;
const host = `localhost:${port}`;
const offline = async () => { throw new Error("DEMO_PROVIDER_DISABLED"); };
const fixture = createBffRequestHandler({
  env: {},
  config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [`http://${host}`] },
  upstreamFetch: offline, stripeFetch: offline,
});
const app = next({ dev: false, hostname, port });
await app.prepare();
const render = app.getRequestHandler();
createServer((req, res) => {
  if (req.headers.host !== host) return res.writeHead(421).end();
  const handle = req.url?.startsWith("/api/") ? fixture : render;
  handle(req, res).catch(() => {
    if (res.headersSent) return res.destroy();
    res.writeHead(500).end();
  });
}).listen(port, hostname, () => console.log(`NodeHub demo at http://${host}`));
