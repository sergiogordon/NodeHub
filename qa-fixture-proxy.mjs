import { createServer } from "node:http";

const target = "http://127.0.0.1:8788";
const qaSession = JSON.stringify({
  version: 1,
  route: "/api/session",
  state: "ok",
  data: {
    source: "unetwork",
    authenticated: true,
    walletAddress: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  sources: [{ id: "auth.user", state: "ok" }],
  requestId: "qa-fixture-session",
});

const server = createServer(async (request, response) => {
  if (request.url === "/api/session") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(qaSession);
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const headers = {};
  for (const name of ["accept", "content-type", "cookie", "origin", "user-agent"]) {
    if (request.headers[name]) headers[name] = request.headers[name];
  }
  const upstream = await fetch(target + request.url, {
    method: request.method,
    headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  });
  response.statusCode = upstream.status;
  upstream.headers.forEach((value, name) => {
    if (!["connection", "transfer-encoding"].includes(name)) response.setHeader(name, value);
  });
  response.end(Buffer.from(await upstream.arrayBuffer()));
});

server.listen(8789, "127.0.0.1", () => console.log("QA fixture proxy listening on http://127.0.0.1:8789"));
