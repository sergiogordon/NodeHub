import { useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { BrandMark } from '../brand-mark';
import { ThemeToggle } from '../theme-toggle';
import { Button } from '../ui/button';
import { ACCENT_PALETTE } from '../../lib/accent-constants';
import { useTheme, type Theme } from '../../lib/theme';
import './landing.css';

export interface LandingPageProps {
  authenticated: boolean;
  demoState: 'idle' | 'loading' | 'unavailable' | 'error';
  onDemo: () => void;
}

/** Captures are versioned because `/assets/landing/*` is served immutable. */
const CAPTURE_VERSION = 'v4';

const CAPTURES = {
  overview: { width: 1440, height: 1240 },
  'earnings-chart': { width: 1120, height: 524 },
  nodes: { width: 1440, height: 900 },
  licenses: { width: 1440, height: 1000 },
  messages: { width: 1440, height: 900 },
  'license-pass': { width: 1440, height: 1000 },
  'license-pass-frame': { width: 380, height: 362 },
  'overview-blue': { width: 1440, height: 1240 },
} as const;

type CaptureName = keyof typeof CAPTURES;

const EMBED_SNIPPET = `<div data-nodehub-license-pass data-widget="your_widget_id" data-token="your_integration_token"></div>
<script src="https://manage.unetworknodes.io/widget.js" async></script>`;

function Capture({ name, alt, theme, eager = false, className }: { name: CaptureName; alt: string; theme: Theme; eager?: boolean; className?: string }) {
  const { width, height } = CAPTURES[name];
  return <div className={`landing-capture${className ? ` ${className}` : ''}`} data-capture={name}>
    <img src={`/assets/landing/${name}-${theme}-${CAPTURE_VERSION}.webp`} alt={alt} width={width} height={height} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" />
  </div>;
}

function demoStatusText(demoState: LandingPageProps['demoState']) {
  if (demoState === 'unavailable') return 'The demo is not available on this deployment. Open NodeHub to connect your account.';
  if (demoState === 'error') return 'The demo could not open. Try again, or open NodeHub.';
  if (demoState === 'loading') return 'Preparing the synthetic demo workspace…';
  return '';
}

export function LandingPage({ authenticated, demoState, onDemo }: LandingPageProps) {
  const { theme, toggle } = useTheme();
  const demoStatusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (demoState === 'unavailable' || demoState === 'error') {
      demoStatusRef.current?.focus({ preventScroll: true });
      demoStatusRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [demoState]);
  const openLabel = authenticated ? 'Return to NodeHub' : 'Open NodeHub';
  const demoLoading = demoState === 'loading';
  const openButton = <Button asChild className="landing-button"><a href="#/overview">{openLabel}</a></Button>;

  return <div className="app-shell landing-page">
    <a className="landing-skip" href="#landing-main">Skip to content</a>
    <header className="landing-header landing-container">
      <a className="landing-brand" href="#" aria-label="NodeHub home"><BrandMark className="landing-mark" /><span translate="no">NodeHub</span></a>
      <nav className="landing-nav" aria-label="Public navigation"><a href="#earnings">Product</a><a href="#messages">Messages</a><a href="#license-pass">License Pass</a><a href="#pricing">Pricing</a><a href="#pricing-faq">FAQ</a><a href="#demo">Demo</a></nav>
      <div className="landing-header-actions">
        <ThemeToggle theme={theme} onToggle={toggle} />
        <a className="landing-signin" href="#/overview">{authenticated ? 'Workspace' : 'Sign in'}</a>
        {openButton}
      </div>
    </header>

    <main id="landing-main" tabIndex={-1}>
      <section className="landing-hero" aria-labelledby="landing-title">
        <div className="landing-hero-copy">
          <h1 id="landing-title">Every node, license, and reward in one console.</h1>
          <p>NodeHub is the operator console for Unetwork node owners. See what each node and license earns, answer the operators who lease your licenses, and hand out licenses from your own site.</p>
          <div className="landing-actions">
            {openButton}
            <Button variant="ghost" className="landing-button landing-text-button" onClick={onDemo} disabled={demoLoading}>{demoLoading ? 'Opening demo…' : 'Explore the demo'}<ArrowRight size={16} aria-hidden="true" /></Button>
          </div>
          <p className="landing-hero-note">Sign in with your wallet. The demo runs on synthetic data and needs no wallet.</p>
        </div>
        <Capture theme={theme} name="overview" eager className="landing-hero-capture" alt="NodeHub Overview with synthetic data: reward totals, a $0.61 average per earning license, and a seven-day earnings trend chart." />
      </section>

      <section id="earnings" className="landing-section landing-container" aria-labelledby="landing-earnings">
        <div className="landing-section-head">
          <h2 id="landing-earnings">See how earnings move, day by day.</h2>
          <p>Daily rewards split into unlocked and pending, next to the number of licenses that earned on each UTC day. Point at any day for its totals.</p>
        </div>
        <Capture theme={theme} name="earnings-chart" className="landing-chart-capture" alt="Earnings and earning licenses chart with synthetic data, showing 30 daily bars and a tooltip for September 20 with $447.47 earned by 781 licenses." />
        <dl className="landing-facts">
          <div><dt>Average per earning license</dt><dd>NodeHub counts complete days only, so the open UTC day never pulls it down.</dd></div>
          <div><dt>Change against the prior window</dt><dd>Appears only when returned data covers both windows.</dd></div>
          <div><dt>Today so far</dt><dd>Today’s bar stays marked open until the UTC day closes.</dd></div>
        </dl>
      </section>

      <section id="fleet" className="landing-section landing-container" aria-labelledby="landing-fleet">
        <div className="landing-section-head">
          <h2 id="landing-fleet">From node totals down to a single license.</h2>
        </div>
        <div className="landing-pair">
          <figure>
            <Capture theme={theme} name="nodes" alt="Rewards by node with synthetic data: five nodes with license counts, earning licenses, and seven-day rewards." />
            <figcaption><strong>Rewards by node.</strong> Seven-day totals summed from the earning licenses on each node. Select a node to see the licenses behind it.</figcaption>
          </figure>
          <figure>
            <Capture theme={theme} name="licenses" alt="License inventory with synthetic data: totals for inventory, available, unassigned, and leased licenses above a searchable table." />
            <figcaption><strong>License inventory.</strong> Search by alias or the last four characters, filter by status, and switch between owner (UNO) and operator (ULO) reward views.</figcaption>
          </figure>
        </div>
      </section>

      <section id="messages" className="landing-section landing-container landing-story" aria-labelledby="landing-messages">
        <Capture theme={theme} name="messages" alt="Messages with a synthetic license operator conversation open, the Needs you queue, and a reply composer with Suggest reply." />
        <div className="landing-story-copy">
          <h2 id="landing-messages">Operator messages, sorted by who needs you.</h2>
          <p>License operators (ULOs) who lease your licenses message you from the Unetwork app. The inbox sorts their threads into <strong>Needs you</strong>, <strong>Drafts ready</strong>, and <strong>Waiting</strong>. Open one to see the license behind it, ask for a suggested reply, or start from a template.</p>
          <p>You review every reply before it sends. To reach a group of ULOs with one note, send a broadcast. NodeHub checks each operator’s messaging opt-in first.</p>
        </div>
      </section>

      <section id="license-pass" className="landing-band" aria-labelledby="landing-license-pass">
        <div className="landing-container landing-pass">
          <div className="landing-pass-copy">
            <h2 id="landing-license-pass">Hand out licenses from your own site.</h2>
            <p>Build a pool of licenses, set the lease terms written at issuance, and paste one embed. Visitors press <strong>Get a lease code</strong> and redeem it in the Unetwork app. They never choose or see a license ID.</p>
            <pre className="landing-code" aria-label="License Pass embed snippet" tabIndex={0} translate="no"><code>{EMBED_SNIPPET}</code></pre>
            <p className="landing-fine">Already embedding a Udash dispenser? Keep the markup and point the script at NodeHub. The loader posts the integration token into the frame, never into its URL. Lease codes issue only while provider write access is enabled.</p>
          </div>
          <div className="landing-pass-visual">
            <Capture theme={theme} name="license-pass" alt="License Pass settings with synthetic data: an enabled public dispenser, lease terms, and the website embed snippet with its token masked." />
            <figure className="landing-pass-frame">
              <Capture theme={theme} name="license-pass-frame" alt="The embedded License Pass frame as a visitor sees it: a Get a lease code button and three redemption steps." />
              <figcaption>What a visitor sees</figcaption>
            </figure>
          </div>
        </div>
      </section>

      <section className="landing-section landing-container landing-story landing-story-reverse" aria-labelledby="landing-accent">
        <div className="landing-story-copy">
          <h2 id="landing-accent">Your accent, across the console.</h2>
          <p>Pick one of {ACCENT_PALETTE.length} presets or any custom color in Settings. Charts, controls, and the canvas shade follow it in light and dark. NodeHub saves the choice for your wallet in this browser.</p>
          <ul className="landing-swatches" aria-label="Accent presets">
            {ACCENT_PALETTE.map(preset => <li key={preset.id} style={{ ['--swatch' as string]: preset.hex }}><span className="sr-only">{preset.label}</span></li>)}
          </ul>
        </div>
        <Capture theme={theme} name="overview-blue" alt="NodeHub Overview with the blue accent: blue chart bars, controls, and canvas shade, using synthetic data." />
      </section>

      <section id="pricing" className="landing-section landing-container" aria-labelledby="landing-pricing-title">
        <div className="landing-section-head">
          <h2 id="landing-pricing-title">One console, with a plan for every fleet.</h2>
          <p>All current NodeHub features are planned to remain available across plans. Recommended node ranges are guidance for choosing a fit. Planned AI reply allowances will increase by plan; exact limits are being finalized before those terms take effect.</p>
        </div>
        <p className="landing-pricing-availability">The prices and AI allowances below describe planned plan terms. New accounts currently start on the Owner pilot; Starter and Pro checkout is not available yet. No surprise AI overage charges will be added.</p>

        <div className="landing-pricing-grid">
          <article className="landing-plan" aria-labelledby="landing-plan-free">
            <div className="landing-plan-top">
              <div>
                <p className="landing-plan-label">Free</p>
                <h3 id="landing-plan-free">For getting started</h3>
              </div>
              <p className="landing-plan-price"><strong>$0</strong><span> ongoing</span></p>
            </div>
            <p className="landing-plan-fit">Recommended for 1–2 nodes</p>
            <ul className="landing-plan-details">
              <li>All current NodeHub features</li>
              <li>Planned AI allowance is being finalized</li>
              <li>Ongoing plan; terms may change in the future with notice</li>
            </ul>
            <Button asChild className="landing-button landing-plan-action"><a href="#/overview">{authenticated ? 'Open NodeHub' : 'Open current Owner pilot'}</a></Button>
          </article>

          <article className="landing-plan" aria-labelledby="landing-plan-starter">
            <div className="landing-plan-top">
              <div>
                <p className="landing-plan-label">Starter</p>
                <h3 id="landing-plan-starter">More room to grow</h3>
              </div>
              <p className="landing-plan-price"><strong>$9</strong><span> / month</span></p>
            </div>
            <p className="landing-plan-fit">Recommended for 3–7 nodes</p>
            <ul className="landing-plan-details">
              <li>All current NodeHub features</li>
              <li>More included AI usage when plan terms take effect</li>
              <li>Paid access is not available yet</li>
            </ul>
          </article>

          <article className="landing-plan landing-plan-pro" aria-labelledby="landing-plan-pro">
            <div className="landing-plan-top">
              <div>
                <p className="landing-plan-label">Pro</p>
                <h3 id="landing-plan-pro">For larger operations</h3>
              </div>
              <p className="landing-plan-price"><strong>$19</strong><span> / month</span></p>
            </div>
            <p className="landing-plan-fit">Recommended for larger UNOs, more active ULOs, or 8+ nodes</p>
            <ul className="landing-plan-details">
              <li>All current NodeHub features</li>
              <li>Highest included AI usage when plan terms take effect</li>
              <li>Paid access is not available yet</li>
            </ul>
          </article>
        </div>
      </section>

      <section id="pricing-faq" className="landing-section landing-container landing-pricing-faq" aria-labelledby="landing-pricing-faq-title">
        <div className="landing-section-head">
          <h2 id="landing-pricing-faq-title">Pricing questions</h2>
          <p>How plan fit, feature access, AI usage, and availability work.</p>
        </div>
        <div className="landing-faq-list">
          <details>
            <summary>Do paid plans unlock more features?</summary>
            <p>No. All current NodeHub features are planned to remain available across plans. Plans are expected to differ in recommended fleet fit and included AI usage.</p>
          </details>
          <details>
            <summary>Are the node ranges hard limits?</summary>
            <p>No. The ranges are recommendations to help you choose a plan. They do not describe an enforced node limit or automatic upgrade.</p>
          </details>
          <details>
            <summary>How does included AI usage work?</summary>
            <p>New accounts currently start on the Owner pilot. AI reply limits for the planned Free, Starter, and Pro terms are still being finalized; once those terms take effect, included usage will increase by plan. Exact limits will be confirmed before the terms change, and there will be no surprise overage charges.</p>
          </details>
          <details>
            <summary>Can I get Starter or Pro now?</summary>
            <p>Not yet. Starter is planned at $9 per month and Pro at $19 per month, but paid checkout is not available yet.</p>
          </details>
          <details>
            <summary>Is the Free plan a trial?</summary>
            <p>No. Free is an ongoing plan, not a 30-day trial. The Free offering may change in the future with notice. New accounts currently enter the Owner pilot while Free plan terms are being finalized.</p>
          </details>
        </div>
      </section>

      <section id="demo" className="landing-demo" aria-labelledby="landing-demo-title">
        <div className="landing-container landing-demo-inner">
          <div>
            <h2 id="landing-demo-title">Try the full console on synthetic data.</h2>
            <p>The demo opens the real NodeHub workspace with a synthetic fleet. You don’t need a wallet or provider account, and the demo sends nothing.</p>
          </div>
          <div className="landing-demo-actions">
            <Button className="landing-button" onClick={onDemo} disabled={demoLoading}>{demoLoading ? 'Opening demo…' : 'Open the demo'}</Button>
            <p className="landing-demo-status" ref={demoStatusRef} tabIndex={-1} role="status" aria-live="polite">{demoStatusText(demoState)}</p>
          </div>
        </div>
      </section>
    </main>

    <footer className="landing-footer landing-container">
      <div>
        <a className="landing-brand" href="#"><BrandMark className="landing-mark" /><span translate="no">NodeHub</span></a>
        <p>An independent operator console for Unetwork node owners.</p>
      </div>
      <nav aria-label="Footer navigation"><a href="#earnings">Product</a><a href="#license-pass">License Pass</a><a href="#pricing">Pricing</a><a href="#pricing-faq">FAQ</a><a href="#demo">Demo</a><a href="#/overview">{authenticated ? 'Workspace' : 'Sign in'}</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav>
      <p className="landing-relationship">NodeHub is not the Unetwork platform and does not control network rewards, task assignments, or withdrawals.</p>
    </footer>
  </div>;
}
