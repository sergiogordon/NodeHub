import { createBffServer, configFromEnv } from "./bff.mjs";
import { assertProductionConfig } from "./production-config.mjs";
import { createStaticSite } from "./static-site.mjs";
import { fileURLToPath } from "node:url";

const INTERNAL_ERROR_BODY = '{"error":{"code":"INTERNAL_SERVER_ERROR"}}';

export function createProductionRequestHandler({ api, site, host, log = console.error }) {
return (req, res) => {
  if (req.headers.host !== host) { res.writeHead(421); res.end(); return; }
  res.setHeader("strict-transport-security", "max-age=31536000");
  Promise.resolve().then(() => req.url?.split("?")[0].startsWith("/api/") ? api(req, res) : site(req, res)).catch(() => {
    log(JSON.stringify({ event: "request_failed" }));
    // Once a response has started, appending a JSON error would hand the client
    // a declared-success body with stray JSON; destroy the partial response instead.
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(INTERNAL_ERROR_BODY);
  });
};
}

export function createProductionServer({ env = process.env, directory = fileURLToPath(new URL("../dist", import.meta.url)), upstreamFetch } = {}) {
const config = configFromEnv(env);
assertProductionConfig(env, config);
const site = createStaticSite(directory);
const server = createBffServer({ env, upstreamFetch });
const api = server.listeners("request")[0];
server.removeAllListeners("request");
server.on("request", createProductionRequestHandler({ api, site, host: new URL(config.allowedOrigins[0]).host }));
server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 64;
return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
const server = createProductionServer();
server.listen(Number(process.env.PORT ?? 8787), "127.0.0.1", () => console.log(JSON.stringify({ event: "nodehub_started", profile: "single-process" })));
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
  server.close(() => process.exit(0));
  setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 150000).unref();
});
}
