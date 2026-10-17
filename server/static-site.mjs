import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep, extname } from "node:path";
import { contentSecurityPolicy } from "./static-policy.mjs";

export function createStaticSite(directory) {
  const root = realpathSync(directory);
  const index = readFileSync(resolve(root, "index.html"));
  const hashes = [...index.toString().matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .filter(match => match[1].trim())
    .map(match => `'sha256-${createHash("sha256").update(match[1]).digest("base64")}'`);
  const types = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  const rootFiles = {
    "/robots.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=3600", file: "robots.txt" },
    "/sitemap.xml": { type: "application/xml; charset=utf-8", cache: "public, max-age=3600", file: "sitemap.xml" },
    "/llms.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=300", file: "llms.txt" },
    "/docs/license-pass.md": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300", file: "docs/license-pass.md" },
    "/docs/license-pass": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300", file: "docs/license-pass.md" },
  };
  const entryPaths = new Set(["/", "/index.html", "/privacy", "/privacy/", "/terms", "/terms/"]);
  const entryResponse = (req, res, status = 200) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : index);
  };
  return (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("permissions-policy", "camera=(), geolocation=(), microphone=()");
    res.setHeader("content-security-policy", contentSecurityPolicy(hashes));
    if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return; }
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
    catch { res.writeHead(400); res.end(); return; }
    if (entryPaths.has(pathname)) { entryResponse(req, res); return; }
    const rootFile = rootFiles[pathname];
    if (rootFile) {
      try {
        const file = realpathSync(resolve(root, rootFile.file));
        if (file !== resolve(root, rootFile.file) || !statSync(file).isFile()) throw new Error();
        res.writeHead(200, { "content-type": rootFile.type, "cache-control": rootFile.cache });
        res.end(req.method === "HEAD" ? undefined : readFileSync(file));
      } catch { res.writeHead(404); res.end(); }
      return;
    }
    // Only build assets are public. No source, secrets, source maps or SPA
    // fallbacks for missing assets. NodeHub uses hash navigation.
    if (!pathname.startsWith("/assets/") || !types[extname(pathname)]) {
      // Extensionless page requests receive the React entry document so the
      // app can render its branded 404 state; source/secrets and missing assets
      // remain empty 404s and never become SPA fallbacks.
      if (!extname(pathname) && !pathname.startsWith("/assets/")) { entryResponse(req, res, 404); return; }
      res.writeHead(404); res.end(); return;
    }
    try {
      const file = realpathSync(resolve(root, `.${pathname}`));
      if (!file.startsWith(root + sep + "assets" + sep) || !statSync(file).isFile()) throw new Error();
      const bytes = readFileSync(file);
      res.writeHead(200, { "content-type": types[extname(file)], "cache-control": "public, max-age=31536000, immutable" });
      res.end(req.method === "HEAD" ? undefined : bytes);
    } catch { res.writeHead(404); res.end(); }
  };
}
