"use client";

import dynamic from "next/dynamic";

// Phase 1 of the Next.js migration: the existing Vite single-page app, mounted
// client-side only. It still owns routing (pathname for public pages, hash for
// the workspace), so behaviour matches the Vite build exactly.
const PublicEntry = dynamic(
  () => import("../src/theme-bootstrap").then(() => import("../src/public-entry")).then((m) => m.PublicEntry),
  { ssr: false },
);

export function Spa() {
  return <PublicEntry />;
}
