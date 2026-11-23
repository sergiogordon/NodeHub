import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "../src/index.css";
import { CookieConsentBanner } from "../src/components/cookie-consent";
import { AccentBootstrap } from "./accent-bootstrap";
import { HEAD_SCRIPT } from "./head-script";
import { siteMetadata, siteViewport } from "./site-metadata";

export const metadata = siteMetadata;
export const viewport = siteViewport;

/**
 * An empty request-time hole in every document. With Partial Prerendering it
 * keeps each page a static shell plus a per-request resume, and the resume is
 * where Next.js emits its inline RSC payload scripts, stamped with the
 * request's CSP nonce. Without a hole a page would be fully static and its
 * inline scripts would carry no nonce at all. See docs/architecture/nextjs-migration.md
 * ("Partial Prerendering and the nonce").
 */
async function RequestTime() {
  await connection();
  return null;
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* A build-time constant, allowed by its hash in the CSP (proxy.ts). */}
        <script dangerouslySetInnerHTML={{ __html: HEAD_SCRIPT }} />
      </head>
      <body>
        <div id="root">
          <CookieConsentBanner />
          {children}
        </div>
        <AccentBootstrap />
        <Suspense fallback={null}><RequestTime /></Suspense>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
