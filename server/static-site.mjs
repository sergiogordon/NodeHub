import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep, extname } from "node:path";

export function createStaticSite(directory) {
  const root = realpathSync(directory);
  const index = readFileSync(resolve(root, "index.html"));
  const hashes = [...index.toString().matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .filter(match => match[1].trim())
    .map(match => `'sha256-${createHash("sha256").update(match[1]).digest("base64")}'`);
  const types = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  return (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("content-security-policy", `default-src 'self'; script-src 'self' ${hashes.join(" ")}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
    if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return; }
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
    catch { res.writeHead(400); res.end(); return; }
    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : index); return;
    }
    // Only build assets are public. No source, secrets, source maps or SPA
    // fallbacks for missing assets. NodeHub uses hash navigation.
    if (!pathname.startsWith("/assets/") || !types[extname(pathname)]) { res.writeHead(404); res.end(); return; }
    try {
      const file = realpathSync(resolve(root, `.${pathname}`));
      if (!file.startsWith(root + sep + "assets" + sep) || !statSync(file).isFile()) throw new Error();
      const bytes = readFileSync(file);
      res.writeHead(200, { "content-type": types[extname(file)], "cache-control": "public, max-age=31536000, immutable" });
      res.end(req.method === "HEAD" ? undefined : bytes);
    } catch { res.writeHead(404); res.end(); }
  };
}
