import { ACCOUNT_DISCLOSURE } from "../../lib/account-disclosure.mjs";
import { useEffect } from "react";
import { BrandMark } from "../brand-mark";
import { applyPublicMetadata } from "../../lib/public-metadata";
import "./legal-page.css";

export type LegalDocument = "privacy" | "terms";

const LAST_UPDATED = "2026-10-08";

const metadata = {
  privacy: {
    title: "Privacy policy | NodeHub",
    description: "How NodeHub handles wallet, session, account, and operational information for Unetwork Node Operators.",
  },
  terms: {
    title: "Terms & conditions | NodeHub",
    description: "The terms that apply when you use the NodeHub operator-management workspace.",
  },
} as const;

function DocumentHeader({ active }: { active: LegalDocument }) {
  return <header className="public-document-header">
    <a className="public-document-brand" href="/" aria-label="NodeHub home"><BrandMark className="public-document-mark" /><span>NodeHub</span></a>
    <nav aria-label="Legal navigation">
      <a href="/privacy" aria-current={active === "privacy" ? "page" : undefined}>Privacy</a>
      <a href="/terms" aria-current={active === "terms" ? "page" : undefined}>Terms</a>
      <a href="/">Return home</a>
    </nav>
  </header>;
}

function PrivacyPolicy() {
  return <>
    <p className="public-document-kicker">Privacy policy</p>
    <h1>How NodeHub handles information</h1>
    <p className="public-document-lede">NodeHub is an independent operator-management product for Unetwork Node Operators. This policy describes the information the NodeHub application receives, why it is used, and the boundaries around it.</p>
    <p className="public-document-updated">Last updated <time dateTime={LAST_UPDATED}>8 October 2026</time></p>

    <section id="scope"><h2>1. Scope</h2><p>This policy applies to the NodeHub website and operator workspace at <span translate="no">manage.unetworknodes.io</span> and the private beta at <span translate="no">beta.unetworknodes.io</span>. It does not replace the privacy notices or terms of Unetwork, your wallet provider, or any other service you reach through those services.</p></section>
    <section><h2>2. Information NodeHub receives</h2><ul><li><strong>Sign-in information.</strong> When you sign in, NodeHub receives the wallet address, network identifier, and the provider session information needed to request account data. Provider access and refresh tokens stay on the server and are not placed in browser storage or sent in page responses.</li><li><strong>Account information.</strong> The workspace displays the limited license, fleet, reward, bridge, and conversation fields that the current provider contract allows NodeHub to read for the signed-in account.</li><li><strong>Operational information.</strong> NodeHub creates request identifiers and uses network/request metadata for security, rate limiting, troubleshooting, and auditability. It does not ask for seed phrases, private keys, passwords, one-time codes, or wallet signatures outside the sign-in challenge.</li><li><strong>Demo information.</strong> The public demo uses synthetic fixture data and a short-lived, HttpOnly demo cookie. It is not connected to a provider account.</li></ul></section>
    <section><h2>3. How information is used</h2><p>NodeHub uses this information to authenticate a session, display the operator workspace, protect account-scoped reads, maintain security controls, diagnose failures, and preserve the audit trail for approved operational actions. NodeHub does not use wallet or account data for advertising, sell it, or claim control over network rewards or withdrawals.</p></section>
    <section id="cookies"><h2>4. Cookies and local storage</h2><p>NodeHub uses necessary, host-only HttpOnly cookies for sign-in and the synthetic demo. They are scoped to the NodeHub host, sent only over HTTPS in deployment, and expire when the session or demo window ends. The cookie notice acknowledgement is stored in browser local storage so the notice can stay dismissed; it is not an authentication credential.</p><p>No advertising cookies or optional tracking cookies are enabled in this deployment. Your browser, wallet extension, hosting provider, or Unetwork may set separate cookies under their own notices.</p></section>
    <section><h2>5. Sharing and service providers</h2><p>Account reads are sent from NodeHub’s server to the configured Unetwork/provider endpoints under the signed-in session. Cloud hosting, durable storage, and security tooling may process the minimum technical information needed to operate the service. NodeHub does not send private keys, seed phrases, or browser-stored credentials to those services.</p></section>
    <section id="google-ocr"><h2>Google OCR for private uploads</h2><p>{ACCOUNT_DISCLOSURE.googleText}</p><p>A single affirmative acceptance of the current terms and privacy policy records the private-upload disclosure together with the account, signed-in user, document versions, action, decision and time. Existing Google OCR declines or withdrawals remain in effect until you explicitly restore permission in Terms and privacy. Prior sign-ins and upload checkboxes are not backfilled as acceptance. Material changes require review again. Acceptance and withdrawal records are retained for security and accountability; contact the NodeHub operator with deletion questions.</p><p>Version: {ACCOUNT_DISCLOSURE.googleVersion}. <a href="https://cloud.google.com/vision/docs/data-usage" target="_blank" rel="noreferrer">Google data handling</a></p></section>
    <section><h2>6. Retention and security</h2><p>Session cookies expire automatically, and demo access is limited to a short-lived synthetic session. Other operational records are retained only as needed for account access, security, troubleshooting, and product operations in the configured deployment. NodeHub uses server-held credentials, origin checks, HTTPS/HSTS, content-security policy, tenant checks, and fail-closed behavior to reduce unauthorized access; no internet service can promise absolute security.</p></section>
    <section><h2>7. Your choices</h2><p>You can decline the synthetic demo, sign out, clear site data, or stop using NodeHub. For an access, correction, deletion, or privacy question, contact the NodeHub administrator or product operator who gave you access. Include only the minimum information needed; never send a private key, seed phrase, password, or one-time code.</p></section>
    <section><h2>8. Changes</h2><p>NodeHub may update this policy when the product or its data practices change. The “Last updated” date above identifies the current version. Material changes should be reviewed before continued use.</p></section>
  </>;
}

function TermsAndConditions() {
  return <>
    <p className="public-document-kicker">Terms &amp; conditions</p>
    <h1>Terms for using NodeHub</h1>
    <p className="public-document-lede">These terms describe the basic conditions for using the NodeHub operator-management workspace. NodeHub is an independent product and is not the Unetwork platform.</p>
    <p className="public-document-updated">Last updated <time dateTime={LAST_UPDATED}>8 October 2026</time></p>

    <section><h2>1. The service</h2><p>NodeHub provides a browser workspace for viewing provider-reported fleet, license, reward, bridge, and support information. Some controls are intentionally read-only or review-only until the provider contract, authorization, and verified readback are complete. A preview, draft, or synthetic demo is not a completed provider action.</p></section>
    <section><h2>2. Your account and wallet</h2><p>You are responsible for the wallet, provider account, device, browser, and network you use to access NodeHub. Never share a private key, seed phrase, password, one-time code, or wallet approval with NodeHub staff or a support draft. You must promptly stop using the service if you believe your account or wallet is compromised.</p></section>
    <section><h2>3. Provider and third-party services</h2><p>Unetwork, wallet providers, hosting providers, and other third parties have their own contracts, availability, fees, and policies. NodeHub does not control provider rewards, task assignments, withdrawals, leases, account eligibility, or the terms displayed by those services. A NodeHub screen cannot override a provider decision.</p></section>
    <section id="google-ocr"><h2>Private upload extraction</h2><p>When you request visual extraction of private images or selected PDF pages, NodeHub uses Google Cloud Vision under the processing disclosure in the <a href="/privacy#google-ocr">privacy policy</a>. Accepting the current terms and privacy policy includes this disclosure in one affirmative action for your account; it does not authorize unrelated providers or grant spending approval. Your earlier Google OCR decline or withdrawal stays in effect until you explicitly restore permission. You can withdraw permission for future Google OCR requests in Terms and privacy; native PDF text extraction remains available. Submit only content you have permission to process and review extracted drafts before publishing them as private support knowledge.</p><p>Terms version: {ACCOUNT_DISCLOSURE.termsVersion}. Privacy version: {ACCOUNT_DISCLOSURE.privacyVersion}.</p></section>
    <section><h2>4. Acceptable use</h2><p>Use NodeHub only for lawful account management and operational review. Do not probe, scrape, overload, bypass origin or tenant controls, submit credentials or secrets, impersonate another operator, or use the service to make an unauthorized provider change. Automated access must respect the published service boundaries and rate limits.</p></section>
    <section><h2>5. Availability and accuracy</h2><p>NodeHub may be unavailable, incomplete, delayed, or wrong when an upstream provider is unavailable or returns partial data. The workspace labels those states where it can and does not infer a successful result from a missing response. Verify material decisions with the authoritative provider and keep your own records.</p></section>
    <section><h2>6. Intellectual property</h2><p>NodeHub’s application, code, visual design, and product content remain protected by their applicable rights. These terms give you a limited, revocable permission to use the service for its intended purpose; they do not transfer ownership or permit redistribution of the application.</p></section>
    <section><h2>7. Disclaimers and limitation</h2><p>To the extent permitted by applicable law, NodeHub is provided without a promise of uninterrupted availability, provider acceptance, reward amount, financial return, or fitness for a particular purpose. Do not treat NodeHub as financial, legal, tax, or security advice. Nothing here limits rights or remedies that applicable law does not allow a service to exclude.</p></section>
    <section><h2>8. Changes and contact</h2><p>NodeHub may change the service or these terms as the product evolves. The “Last updated” date above identifies the current version. Questions about access or these terms should go to the NodeHub administrator or product operator who provided access; official Unetwork account issues should go to official Unetwork support.</p></section>
  </>;
}

// `documentId`, not `document`: the latter would shadow the DOM global inside
// this component and silently turn any future DOM access into a string op.
export function LegalPage({ documentId }: { documentId: LegalDocument }) {
  useEffect(() => {
    applyPublicMetadata({ ...metadata[documentId], path: `/${documentId}` });
  }, [documentId]);

  return <div className="public-document-page">
    <a className="public-document-skip" href="#main-content">Skip to content</a>
    <DocumentHeader active={documentId} />
    <main className="public-document" id="main-content" tabIndex={-1}>
      {documentId === "privacy" ? <PrivacyPolicy /> : <TermsAndConditions />}
    </main>
    <footer className="public-document-footer"><span>NodeHub · Independent operator-management product</span><span><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span></footer>
  </div>;
}
