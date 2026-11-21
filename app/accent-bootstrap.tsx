"use client";

import { useEffect } from "react";

/**
 * The head script sets the theme before paint; the stored accent (a computed
 * token bundle, src/lib/accent.ts) is applied once the client loads.
 */
export function AccentBootstrap() {
  useEffect(() => { void import("../src/theme-bootstrap"); }, []);
  return null;
}
