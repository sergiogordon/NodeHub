import { useEffect } from "react";
import { BrandMark } from "../brand-mark";
import { applyPublicMetadata } from "../../lib/public-metadata";
import "./legal-page.css";

export type LegalDocument = "privacy" | "terms";

const LAST_UPDATED = "2026-10-27";
const OPERATOR_NAME = "Crown Capital Ventures LLC";
const CONTACT_EMAIL = "help@crowncapitalventures.us";

const metadata = {
  privacy: {
    title: "Privacy policy | NodeHub",
    description:
      "How Crown Capital Ventures LLC processes information when you use the NodeHub operator console for Unetwork node owners.",
  },
  terms: {
    title: "Terms & conditions | NodeHub",
    description:
      "Terms for using NodeHub, the Unetwork node operator console operated by Crown Capital Ventures LLC.",
  },
} as const;

function DocumentHeader({ active }: { active: LegalDocument }) {
  return (
    <header className="public-document-header">
      <a className="public-document-brand" href="/" aria-label="NodeHub home">
        <BrandMark className="public-document-mark" />
        <span>NodeHub</span>
      </a>
      <nav aria-label="Legal navigation">
        <a href="/privacy" aria-current={active === "privacy" ? "page" : undefined}>Privacy</a>
        <a href="/terms" aria-current={active === "terms" ? "page" : undefined}>Terms</a>
        <a href="/">Return home</a>
      </nav>
    </header>
  );
}

function PrivacyPolicy() {
  return (
    <>
      <p className="public-document-kicker">Privacy policy</p>
      <h1>NodeHub privacy notice</h1>
      <p className="public-document-lede">
        This notice describes how information is handled when you use NodeHub at{" "}
        <span translate="no">manage.unetworknodes.io</span>. It does not replace the privacy notices or terms of
        Unetwork, your wallet provider, or other services you use with NodeHub.
      </p>
      <p className="public-document-updated">
        Last updated <time dateTime={LAST_UPDATED}>27 October 2026</time>
      </p>

      <section id="who">
        <h2>1. Who we are</h2>
        <p>
          NodeHub is operated by {OPERATOR_NAME}, a Texas limited liability company based in Dallas, Texas, which is
          responsible for personal information processed to provide NodeHub. Privacy questions and requests:{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </section>

      <section>
        <h2>2. What we collect</h2>
        <ul>
          <li>
            <strong>Sign-in information.</strong> Your wallet address and the information needed to sign you in and
            retrieve account data on your behalf.
          </li>
          <li>
            <strong>Account information.</strong> License, fleet, reward, message, and related fields we retrieve from
            Unetwork for the signed-in account and show in the workspace.
          </li>
          <li>
            <strong>Content you create.</strong> Draft replies, broadcasts, License Pass settings, and other information
            you enter in NodeHub.
          </li>
          <li>
            <strong>Technical and usage information.</strong> IP address, device and browser information, and service
            logs used for security, operations, and troubleshooting.
          </li>
          <li>
            <strong>Demo information.</strong> The public demo uses synthetic data and a short-lived demo cookie. It is not
            connected to a live Unetwork account.
          </li>
        </ul>
        <p>
          NodeHub does not ask for seed phrases, private keys, or passwords, and does not use wallet or account data for
          advertising.
        </p>
      </section>

      <section>
        <h2>3. How we use it</h2>
        <p>
          We use this information to provide, secure, and improve NodeHub; to operate AI-assisted features you choose to
          use; to communicate with you about the service; to prevent abuse; and to comply with law. We do not sell
          personal information for money.
        </p>
      </section>

      <section>
        <h2>4. Sharing</h2>
        <p>
          We retrieve your account data from Unetwork on your behalf and share information with service providers that
          act for us, in these categories: hosting and cloud infrastructure; database storage; payment processing;
          AI processing; and communications tools used to operate the service. We also share with Unetwork as needed to
          provide NodeHub, and with authorities when the law requires it. A current list of providers is available on
          request.
        </p>
      </section>

      <section>
        <h2>5. Operator data</h2>
        <p>
          If you bring license-operator data or messages into NodeHub, you are responsible for having the right to do
          so. We process that data on your behalf to provide the service.
        </p>
      </section>

      <section id="cookies">
        <h2>6. Cookies and local storage</h2>
        <p>
          NodeHub uses necessary cookies and local storage for sign-in, security, demo access, and preferences (including
          dismissing the cookie notice). No advertising or optional tracking cookies are enabled in this deployment. Your
          browser, wallet extension, or Unetwork may set separate cookies under their own notices.
        </p>
      </section>

      <section>
        <h2>7. Retention</h2>
        <p>
          We keep information as long as reasonably needed for the purposes above, including security, troubleshooting,
          and legal compliance, and then delete or de-identify it.
        </p>
      </section>

      <section>
        <h2>8. Your rights</h2>
        <p>
          Depending on where you live, you may have the right to access, correct, delete, or obtain a copy of your
          personal information, and to withdraw consent where processing is based on consent. Email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with the subject &quot;Privacy Request&quot;. We will
          verify your identity and respond within the time required by applicable law. We may retain information where the
          law allows.
        </p>
        <p>
          You can decline the demo, sign out, clear site data, or stop using NodeHub at any time. Never send a private
          key, seed phrase, password, or one-time code by email.
        </p>
      </section>

      <section>
        <h2>9. Security</h2>
        <p>
          We use reasonable administrative, technical, and physical safeguards. No online service is completely secure,
          and we cannot guarantee the security of your information.
        </p>
      </section>

      <section>
        <h2>10. Where we process data</h2>
        <p>
          We are based in the United States and process information there and wherever our providers operate. If you are
          in Canada, your information may be stored outside Canada and may be accessible to foreign authorities under
          local law.
        </p>
      </section>

      <section>
        <h2>11. Children</h2>
        <p>NodeHub is only for people 18 and older. We do not knowingly collect information from anyone under 18.</p>
      </section>

      <section>
        <h2>12. Changes</h2>
        <p>
          We may update this notice by posting a new version with a new &quot;Last updated&quot; date. Material changes
          should be reviewed before continued use.
        </p>
      </section>
    </>
  );
}

function TermsAndConditions() {
  return (
    <>
      <p className="public-document-kicker">Terms &amp; conditions</p>
      <h1>NodeHub terms of use</h1>
      <p className="public-document-lede">
        NodeHub (<span translate="no">manage.unetworknodes.io</span>) is operated by {OPERATOR_NAME}, a Texas limited
        liability company (&quot;CCV&quot;, &quot;we&quot;, &quot;us&quot;). These terms govern your use of NodeHub. By
        signing in or using the demo, you agree. If you use NodeHub for a business, you agree on its behalf.
      </p>
      <p className="public-document-updated">
        Last updated <time dateTime={LAST_UPDATED}>27 October 2026</time>
      </p>

      <section>
        <h2>1. The service</h2>
        <p>
          NodeHub is software for Unetwork node operators to view license, reward, and message data and to use optional
          tools such as suggested replies, broadcasts, and License Pass. Features may change, be limited, or be
          discontinued at any time. Some features may be unavailable depending on your account or third-party services.
          Data shown in NodeHub comes from third parties and may be delayed, incomplete, or wrong. Verify anything
          important with Unetwork.
        </p>
      </section>

      <section>
        <h2>2. Your responsibilities</h2>
        <p>
          You are responsible for your wallet, keys, Unetwork account, devices, and browser, and for every action taken in
          your workspace. You are solely responsible for your communications with license operators (including any reply or
          broadcast you approve, whether or not it was AI-suggested), the lease terms you set, your License Pass embeds
          and the sites they appear on, your compliance with Unetwork&apos;s terms and applicable law (including
          messaging-consent and privacy laws), and having the right to process any operator data you bring into NodeHub.
          Never share a private key, seed phrase, password, one-time code, or wallet approval with anyone claiming to
          represent CCV. Stop using NodeHub if you believe your account or wallet is compromised.
        </p>
      </section>

      <section>
        <h2>3. AI features</h2>
        <p>
          Suggested replies and similar features are generated automatically and may be inaccurate. Review them before
          sending. CCV is not responsible for content you send.
        </p>
      </section>

      <section>
        <h2>4. Acceptable use</h2>
        <p>
          Do not misuse NodeHub: no probing, scraping, overloading, circumventing access controls, reselling,
          reverse-engineering, sharing credentials, spam, or unlawful use. Automated access must respect published
          service boundaries and rate limits.
        </p>
      </section>

      <section>
        <h2>5. Fees</h2>
        <p>
          Current access may be free or offered as pilot access. Planned pricing is subject to change. If paid plans are
          offered, prices and terms will be shown before you buy, and fees are non-refundable except where the law
          requires otherwise.
        </p>
      </section>

      <section>
        <h2>6. Suspension and termination</h2>
        <p>
          We may suspend, revoke, or end your access or account at any time, with or without cause or notice, including
          for suspected fraud, abuse, inactivity, capacity limits, or a Unetwork decision. You may stop using NodeHub at
          any time. Sections that by their nature should survive termination will survive.
        </p>
      </section>

      <section>
        <h2>7. Third-party services</h2>
        <p>
          NodeHub depends on Unetwork and other third-party services. CCV does not own or operate the Unetwork app or
          network and is not responsible for their availability, decisions, rewards, tasks, withdrawals, fees, or
          policy changes, including changes that limit or break NodeHub features. NodeHub is not affiliated with or
          endorsed by Unetwork. Wallet providers, app stores, carriers, and hosts have their own terms; a NodeHub screen
          cannot override a third-party decision.
        </p>
      </section>

      <section>
        <h2>8. No guarantee of rewards or outcomes</h2>
        <p>
          Rewards and network activity are set by Unetwork and may vary or be zero. They are not wages, guaranteed
          income, interest, or a return on investment. Any figure, example, or past result is illustrative only. CCV does
          not guarantee approval, task availability, reward amounts, uptime, data accuracy, or the timing or completion of
          any withdrawal or lease action.
        </p>
      </section>

      <section>
        <h2>9. Intellectual property</h2>
        <p>
          CCV owns NodeHub and its content. We give you a limited, revocable, non-transferable right to use NodeHub for
          its intended purpose. Feedback you give may be used without obligation.
        </p>
      </section>

      <section>
        <h2>10. Disclaimer of warranties</h2>
        <p>
          NodeHub is provided &quot;AS IS&quot; and &quot;AS AVAILABLE&quot;. To the fullest extent the law allows, CCV
          disclaims all warranties, express or implied, including merchantability, fitness for a particular purpose,
          title, non-infringement, accuracy, and uninterrupted or error-free operation. Nothing in NodeHub is financial,
          legal, tax, or security advice.
        </p>
      </section>

      <section>
        <h2>11. Limitation of liability</h2>
        <p>
          To the fullest extent the law allows, CCV and its members, managers, contractors, and agents will not be
          liable for any indirect, incidental, special, consequential, exemplary, or punitive damages, or for lost
          rewards, profits, data, digital assets, or goodwill. CCV&apos;s total liability for all claims relating to
          NodeHub is limited to the greater of (a) the amounts you paid CCV for NodeHub in the 12 months before the
          claim and (b) US $100.
        </p>
      </section>

      <section>
        <h2>12. Indemnity</h2>
        <p>
          You will defend, indemnify, and hold harmless CCV and its members, managers, contractors, and agents from any
          claim, loss, or expense (including reasonable attorneys&apos; fees) arising from your use of NodeHub, your
          breach of these terms or Unetwork&apos;s terms, content you send, or your violation of any law or third-party
          right.
        </p>
      </section>

      <section>
        <h2>13. Dispute resolution; arbitration; class waiver</h2>
        <p>
          Please contact us first at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and give us 30 days to try
          to resolve any dispute informally. Any dispute that is not resolved will be decided by binding individual
          arbitration administered by the American Arbitration Association under its Consumer Arbitration Rules, seated in
          Texas. Either party may instead bring an individual claim in small-claims court. You and CCV waive any right to
          a jury trial and to participate in a class, collective, or representative action. You may opt out of arbitration
          within 30 days of first accepting these terms by emailing {CONTACT_EMAIL} with &quot;Arbitration Opt-Out&quot;
          in the subject. If this section is unenforceable for a claim, that claim goes only to the state or federal
          courts located in Dallas County, Texas. For residents of a province whose laws restrict consumer arbitration or
          class waivers, this section applies only as far as those laws allow.
        </p>
      </section>

      <section>
        <h2>14. Governing law</h2>
        <p>
          These terms are governed by the laws of the State of Texas and the Federal Arbitration Act, without regard to
          conflict-of-law rules.
        </p>
      </section>

      <section>
        <h2>15. Changes</h2>
        <p>
          We may change NodeHub or these terms at any time by posting an updated version with a new &quot;Last
          updated&quot; date. Changes apply going forward. By continuing to use NodeHub after a change, you accept the
          updated terms.
        </p>
      </section>

      <section>
        <h2>16. General</h2>
        <p>
          These terms and our Privacy Policy are the entire agreement regarding NodeHub. If any provision is
          unenforceable, the rest remains in effect. Our failure to enforce a provision is not a waiver. You may not
          assign these terms. We may assign them. Notices to you may be sent by email or posted in the service.
        </p>
      </section>

      <section>
        <h2>17. Contact</h2>
        <p>
          {OPERATOR_NAME}, Dallas, Texas. Questions about these terms or access:{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. Official Unetwork account issues should go to official
          Unetwork support.
        </p>
      </section>
    </>
  );
}

// `documentId`, not `document`: the latter would shadow the DOM global inside
// this component and silently turn any future DOM access into a string op.
export function LegalPage({ documentId }: { documentId: LegalDocument }) {
  useEffect(() => {
    applyPublicMetadata({ ...metadata[documentId], path: `/${documentId}` });
  }, [documentId]);

  return (
    <div className="public-document-page">
      <a className="public-document-skip" href="#main-content">Skip to content</a>
      <DocumentHeader active={documentId} />
      <main className="public-document" id="main-content" tabIndex={-1}>
        {documentId === "privacy" ? <PrivacyPolicy /> : <TermsAndConditions />}
      </main>
      <footer className="public-document-footer">
        <span>NodeHub · Operated by {OPERATOR_NAME}</span>
        <span>
          <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>
        </span>
      </footer>
    </div>
  );
}
