"use client";

import { useEffect, useState } from "react";
import "./cookie-consent.css";

const CONSENT_STORAGE_KEY = "nodehub.cookie-notice.v1";
// A dismissal record, not a consent record: this deployment sets only
// necessary cookies, so there is no optional category to accept or reject. A
// future optional category needs a new key version, or these values would
// silently suppress the notice that asks about it.
const DISMISSED = "dismissed";

export function CookieConsentBanner() {
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      setVisible(window.localStorage.getItem(CONSENT_STORAGE_KEY) !== DISMISSED);
    } catch {
      // A storage-disabled browser can still use NodeHub; keep the notice visible.
      setVisible(true);
    }
    setReady(true);
  }, []);

  const acknowledge = () => {
    try {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, DISMISSED);
    } catch {
      // The current tab can still dismiss the notice when persistence is blocked.
    }
    setVisible(false);
  };

  if (!ready || !visible) return null;

  return <aside className="cookie-consent" data-cookie-notice="essential-only" aria-labelledby="cookie-consent-title" role="region">
    <div className="cookie-consent-copy">
      <h2 id="cookie-consent-title">Cookie notice</h2>
      <p>NodeHub uses necessary cookies to keep sign-in and synthetic demo sessions secure. No advertising or optional tracking cookies are enabled in this deployment.</p>
    </div>
    <div className="cookie-consent-actions">
      <a href="/privacy#cookies">Cookie details</a>
      <button type="button" onClick={acknowledge}>Continue with essential cookies</button>
    </div>
  </aside>;
}
