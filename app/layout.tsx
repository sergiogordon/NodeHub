import type { ReactNode } from "react";
import { headers } from "next/headers";
import "../src/index.css";
import { siteMetadata, siteViewport } from "./site-metadata";

export const metadata = siteMetadata;
export const viewport = siteViewport;

// Sets data-theme before first paint so dark mode never flashes light. It only
// mirrors the first block of src/theme-bootstrap.ts (which also runs, with the
// accent, once the client bundle loads). Keep the storage key in sync with
// THEME_STORAGE_KEY in src/lib/theme-constants.ts.
const THEME_SCRIPT = `try{var s=null;try{s=localStorage.getItem("nodehub-theme")}catch(e){}var t=s==="dark"||s==="light"?s:(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  // proxy.ts sets a fresh nonce per document; reading it makes every page dynamic,
  // which a per-request nonce requires anyway.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <div id="root">{children}</div>
      </body>
    </html>
  );
}
