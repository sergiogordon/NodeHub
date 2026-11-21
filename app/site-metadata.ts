import type { Metadata, Viewport } from "next";
import { HOME_METADATA } from "../src/lib/public-metadata";

const ORIGIN = "https://manage.unetworknodes.io";
const IMAGE = {
  url: `${ORIGIN}/assets/landing/overview-light-v4.webp`,
  type: "image/webp",
  width: 1440,
  height: 1240,
  alt: "NodeHub Overview showing reward totals, the average per earning license, and the earnings trend with synthetic demo data.",
};

type PageCopy = { title: string; description: string; twitterDescription?: string; path: string };

/**
 * One public page's head, the server-side counterpart of applyPublicMetadata()
 * in the Vite build: title, description, canonical, Open Graph and Twitter
 * card, all on the canonical origin. Next.js merges metadata per top-level
 * key, so every page restates the full Open Graph and Twitter objects.
 */
export function publicPageMetadata({ title, description, twitterDescription = description, path }: PageCopy): Metadata {
  return {
    metadataBase: new URL(ORIGIN),
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", siteName: "NodeHub", title, description, url: new URL(path, ORIGIN).toString(), images: [IMAGE] },
    twitter: { card: "summary_large_image", title, description: twitterDescription, images: [{ url: IMAGE.url, alt: IMAGE.alt }] },
  };
}

/** The document head index.html carries, expressed through the Metadata API. */
export const siteMetadata: Metadata = publicPageMetadata({ ...HOME_METADATA, path: "/" });

// These track `--app-bg` in both themes, so the browser chrome follows the app.
export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f7f4" },
    { media: "(prefers-color-scheme: dark)", color: "#050706" },
  ],
};
