import { useEffect, useRef } from 'react';
import { BarChart3, Database, MessageCircle, Settings2, Users, Workflow } from 'lucide-react';
import { BrandMark } from '../brand-mark';
import { Button } from '../ui/button';
import { useTheme, type Theme } from '../../lib/theme';
import './landing.css';

export interface LandingPageProps {
  authenticated: boolean;
  demoState: 'idle' | 'loading' | 'unavailable' | 'error';
  onDemo: () => void;
}

function ProductPreview({ name, alt, theme, eager = false, version = "v3" }: { name: string; alt: string; theme: Theme; eager?: boolean; version?: string }) {
  return <div className={`landing-preview landing-preview-${name}`} data-preview={name}><img src={`/assets/landing/${name}-${theme}-${version}.webp`} alt={alt} width={1440} height={1000} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" /></div>;
}

export function LandingPage({ authenticated, demoState, onDemo }: LandingPageProps) {
  const { theme } = useTheme();
  const demoStatusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (demoState === 'unavailable' || demoState === 'error') {
      demoStatusRef.current?.focus({ preventScroll: true });
      demoStatusRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [demoState]);
  const openLabel = authenticated ? 'Return to NodeHub' : 'Open NodeHub';
  const demoButton = (label = 'View demo') => <Button variant="outline" className="landing-button" onClick={onDemo} disabled={demoState === 'loading'}>{demoState === 'loading' ? 'Opening demo…' : label}</Button>;
  const openButton = () => <Button asChild className="landing-button"><a href="#/overview">{openLabel}</a></Button>;
  return <div className="landing-page">
    <a className="landing-skip" href="#landing-main">Skip to content</a>
    <header className="landing-header landing-container">
      <a className="landing-brand" href="#" aria-label="NodeHub home"><BrandMark className="landing-mark" /><span>NodeHub</span></a>
      <nav aria-label="Public navigation"><a href="#product">Product</a><a href="#features">Features</a><a href="#demo">Demo</a><a href="#pricing">Pricing</a></nav>
      <div className="landing-header-actions"><a className="landing-signin" href="#/overview">{authenticated ? 'Workspace' : 'Sign in'}</a>{openButton()}</div>
    </header>
    <main id="landing-main" tabIndex={-1}>
      <section className="landing-hero landing-container" aria-labelledby="landing-title">
        <div className="landing-hero-copy"><h1 id="landing-title">Run your Unetwork operation from one place.</h1><p>Monitor fleet health, manage licenses, review rewards, and support ULOs in one operator workspace.</p><div className="landing-actions">{openButton()}{demoButton()}</div></div>
        <ProductPreview theme={theme} name="overview" eager alt="NodeHub Overview with synthetic fleet health, reward history, and operational attention signals." />
      </section>
      <ul className="landing-proof landing-container" aria-label="Product capabilities"><li>Fleet operations</li><li>License management</li><li>ULO support</li><li>Rewards analysis</li></ul>
      <div id="product" className="landing-stories landing-container">
        <section className="landing-story" aria-labelledby="landing-attention"><ProductPreview theme={theme} name="insights" alt="NodeHub Insights showing synthetic fleet performance and reward comparisons." /><div className="landing-story-copy"><p className="landing-kicker">Overview / Insights</p><h2 id="landing-attention">Know what needs attention.</h2><p>Review fleet health, rewards, and exceptions together, with clear data freshness and provider context.</p></div></section>
        <section className="landing-story landing-story-reverse" aria-labelledby="landing-inventory"><div className="landing-story-copy"><p className="landing-kicker">Licenses</p><h2 id="landing-inventory">Your complete inventory. In context.</h2><p>Search your complete license inventory. Review lease state, explore license details, and keep your place as you work.</p></div><ProductPreview theme={theme} name="licenses" alt="NodeHub Licenses with synthetic inventory, search, filters, and license status." /></section>
        <section className="landing-story" aria-labelledby="landing-conversations"><ProductPreview theme={theme} name="messages" alt="NodeHub Messages with a populated synthetic ULO conversation queue and leased-target review controls." /><div className="landing-story-copy"><p className="landing-kicker">Messages</p><h2 id="landing-conversations">Keep the conversation connected.</h2><p>Review ULO conversations alongside the license and operational context behind them, all in one workspace.</p></div></section>
      </div>
      <section id="demo" className="landing-demo" aria-labelledby="landing-demo-title"><div className="landing-container landing-demo-inner"><div><h2 id="landing-demo-title">A real workspace. Synthetic data.</h2><p>Explore the actual NodeHub application with synthetic data to see how it all fits together.</p>{demoButton('Explore NodeHub demo')}<p className="landing-demo-note">Demo data is synthetic. No provider changes are made.</p><div className="landing-demo-status" ref={demoStatusRef} tabIndex={-1} role="status" aria-live="polite">{demoState === 'unavailable' ? 'Demo is unavailable in this deployment. Open NodeHub to connect your account.' : demoState === 'error' ? 'Demo could not be opened. Please try again or open NodeHub.' : demoState === 'loading' ? 'Preparing the synthetic demo workspace…' : 'Demo availability depends on this deployment.'}</div></div><ProductPreview theme={theme} name="overview" alt="Preview of the synthetic NodeHub demo Overview." /></div></section>
      <section id="features" className="landing-features landing-container" aria-label="NodeHub features">
        <div><h2><Workflow aria-hidden="true" />Operate</h2><p>Review fleet health, complete license inventory, license details, and network tasks.</p></div>
        <div><h2><BarChart3 aria-hidden="true" />Analyze</h2><p>Explore reward history, trends, and fleet-level comparisons with source context.</p></div>
        <div><h2><MessageCircle aria-hidden="true" />Support</h2><p>Review ULO conversations. Review eligible inventory and prepare License Pass settings.</p></div>
        <div><h2><Settings2 aria-hidden="true" />Control</h2><p>Manage account security, settings, and operator preferences. See when data was refreshed.</p></div>
      </section>
      <section className="landing-audience" aria-labelledby="landing-audience-title"><div className="landing-container landing-audience-inner"><div><h2 id="landing-audience-title">Built for operators with more to manage.</h2><p>Whether you’re just getting started or managing at scale, NodeHub helps you stay organized and in control.</p></div><div><h3><BarChart3 aria-hidden="true" />Growing fleet</h3><p>Keep visibility across an expanding license inventory.</p></div><div><h3><Users aria-hidden="true" />Support-heavy operation</h3><p>Keep ULO conversations organized with operational context.</p></div><div><h3><Database aria-hidden="true" />Large inventory</h3><p>Search hundreds or thousands of licenses without losing your place.</p></div></div></section>
      <section id="pricing" className="landing-pricing landing-container" aria-labelledby="landing-pricing-title"><h2 id="landing-pricing-title">Pricing</h2><p>Commercial plans are not yet published.</p></section>
      <section className="landing-final landing-container" aria-labelledby="landing-final-title"><h2 id="landing-final-title">Bring your operation into focus.</h2><p>Monitor, manage, analyze, and support — all in one place.</p><div className="landing-actions">{openButton()}{demoButton()}</div></section>
    </main>
    <footer className="landing-footer landing-container"><div><a className="landing-brand" href="#"><BrandMark className="landing-mark" /><span>NodeHub</span></a><p>An independent operator-management product for Unetwork Node Operators.</p></div><nav aria-label="Footer navigation"><a href="#product">Product</a><a href="#features">Features</a><a href="#demo">Demo</a><a href="#/overview">{authenticated ? 'Workspace' : 'Sign in'}</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav><p className="landing-relationship">NodeHub is not the Unetwork platform and does not control network rewards, task assignments, or withdrawals.</p></footer>
  </div>;
}
