// Local synthetic preview only. No inherited credentials or provider transport.
import { fileURLToPath } from "node:url";
import { createBffServer } from "../server/bff.mjs";
import { createStaticSite } from "../server/static-site.mjs";
import { createNodeRequestHandler } from "../server/runtime/node-runtime.mjs";

const port = 8897;
const host = `127.0.0.1:${port}`;
const env = { NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: `http://${host}` };
const server = createBffServer({ env, upstreamFetch: async () => { throw new Error("SYNTHETIC_PREVIEW_PROVIDER_FORBIDDEN"); } });
const api = server.listeners("request")[0];
server.removeAllListeners("request");
server.on("request", createNodeRequestHandler({ api, site: createStaticSite(fileURLToPath(new URL("../dist", import.meta.url))), host }));
server.listen(port, "127.0.0.1", () => console.log(`Synthetic License Pass preview: http://${host}/#/license-pass`));
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { server.closeAllConnections(); server.close(); });
