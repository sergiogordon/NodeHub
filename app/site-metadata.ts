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

/** The document head index.html carries, expressed through the Metadata API. */
export const siteMetadata: Metadata = {
  metadataBase: new URL(ORIGIN),
  title: HOME_METADATA.title,
  description: HOME_METADATA.description,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "NodeHub",
    title: HOME_METADATA.title,
    description: HOME_METADATA.description,
    url: `${ORIGIN}/`,
    images: [IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: HOME_METADATA.title,
    description: HOME_METADATA.twitterDescription,
    images: [{ url: IMAGE.url, alt: IMAGE.alt }],
  },
};

// These track `--app-bg` in both themes, so the browser chrome follows the app.
export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f7f4" },
    { media: "(prefers-color-scheme: dark)", color: "#050706" },
  ],
};
