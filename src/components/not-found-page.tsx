import { useEffect } from "react";
import { BrandMark } from "./brand-mark";
import { applyPublicMetadata } from "../lib/public-metadata";
import "./legal/legal-page.css";

export function NotFoundPage() {
  useEffect(() => {
    // Deliberately not `window.location.pathname`: a canonical tag must never
    // name the missing URL as the preferred version of the page. The root
    // clears any canonical a previous route set while the 404 status, not the
    // tag, is what keeps this URL out of an index.
    applyPublicMetadata({ title: "Page not found | NodeHub", description: "The NodeHub page you requested could not be found.", path: "/" });
  }, []);

  return <div className="public-document-page public-not-found-page">
    <a className="public-document-skip" href="#main-content">Skip to content</a>
    <header className="public-document-header">
      <a className="public-document-brand" href="/" aria-label="NodeHub home"><BrandMark className="public-document-mark" /><span>NodeHub</span></a>
    </header>
    <main className="public-document" id="main-content" tabIndex={-1}>
      <p className="public-document-kicker">404</p>
      <h1>We couldn’t find that page.</h1>
      <p className="public-document-lede">The link may be outdated, or the page may have moved. Return to the NodeHub home page to continue.</p>
      <p className="public-document-updated"><a className="public-not-found-link" href="/">Return to NodeHub home</a></p>
    </main>
  </div>;
}
