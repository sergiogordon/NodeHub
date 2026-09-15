import { createBffServer, configFromEnv } from "./bff.mjs";
import { assertProductionConfig } from "./production-config.mjs";
import { createStaticSite } from "./static-site.mjs";
import { createNodeRequestHandler } from "./runtime/node-runtime.mjs";
import { fileURLToPath } from "node:url";

// The Node profile keeps its historical entrypoint name; the implementation
// lives in the runtime layer so both runtimes share one boundary contract.
export const createProductionRequestHandler = createNodeRequestHandler;

export function createProductionServer({ env = process.env, directory = fileURLToPath(new URL("../dist", import.meta.url)), upstreamFetch } = {}) {
const config = configFromEnv(env);
assertProductionConfig(env, config);
const site = createStaticSite(directory);
const server = createBffServer({ env, upstreamFetch });
const api = server.listeners("request")[0];
server.removeAllListeners("request");
server.on("request", createNodeRequestHandler({ api, site, host: new URL(config.allowedOrigins[0]).host }));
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
