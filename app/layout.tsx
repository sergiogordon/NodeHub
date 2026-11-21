import type { ReactNode } from "react";
import { headers } from "next/headers";
import "../src/index.css";
import { CookieConsentBanner } from "../src/components/cookie-consent";
import { AccentBootstrap } from "./accent-bootstrap";
import { HEAD_SCRIPT } from "./head-script";
import { siteMetadata, siteViewport } from "./site-metadata";

export const metadata = siteMetadata;
export const viewport = siteViewport;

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
