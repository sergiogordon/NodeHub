import type { ReactNode } from "react";
import { headers } from "next/headers";
import "../src/index.css";
import { CookieConsentBanner } from "../src/components/cookie-consent";
import { AccentBootstrap } from "./accent-bootstrap";
import { siteMetadata, siteViewport } from "./site-metadata";

export const metadata = siteMetadata;
export const viewport = siteViewport;

// Runs before first paint. It sets data-theme so dark mode never flashes light
// (mirroring the first block of src/theme-bootstrap.ts; keep the storage key in
// sync with THEME_STORAGE_KEY in src/lib/theme-constants.ts), and marks a
// `#/...` workspace hash so the server-rendered landing page stays hidden while
// the client-only workspace loads (see app/hash-workspace-gate.tsx).
const HEAD_SCRIPT = `try{var s=null;try{s=localStorage.getItem("nodehub-theme")}catch(e){}var t=s==="dark"||s==="light"?s:(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");var d=document.documentElement;d.dataset.theme=t;d.style.colorScheme=t;if(location.hash.indexOf("#/")===0)d.dataset.workspace="hash"}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  // proxy.ts sets a fresh nonce per document. Reading it makes every page
  // dynamic, which a per-request nonce requires: see docs/nextjs-migration.md
  // ("Static pages and the nonce").
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: HEAD_SCRIPT }} />
      </head>
      <body>
        <div id="root">
          <CookieConsentBanner />
          {children}
        </div>
        <AccentBootstrap />
      </body>
    </html>
  );
}
