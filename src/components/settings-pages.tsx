import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { SETTINGS_SECTIONS, settingsSectionFromHash } from "../lib/settings-navigation";
import type { AccountSession } from "../lib/session";
import type { Theme } from "../lib/theme";
import { AccentColorSettings } from "./accent-color-settings";
import { AccountPlanSummary } from "./account-plan-summary";
import { Button } from "./ui/button";
import "./settings-pages.css";

const Replies = lazy(() => import("./luna-settings").then(module => ({ default: module.LunaSettings })));
const OwnerReplies = lazy(() => import('./owner-beta-luna-status').then(module => ({ default: module.OwnerBetaLunaStatus })));
const Knowledge = lazy(() => import("./luna-knowledge").then(module => ({ default: module.LunaKnowledge })));
const Automation = lazy(() => import("./automation-workspace").then(module => ({ default: module.AutomationWorkspace })));

type Props = {
  session: AccountSession; identity: string; theme: Theme; onToggleTheme: () => void;
  accent: string; onAccentColorChange: (value: string) => void; onAccentColorReset: () => void;
  onUnauthorized: () => void; leasePreferences: ReactNode;
};

export function SettingsPages({ session, identity, theme, onToggleTheme, accent, onAccentColorChange, onAccentColorReset, onUnauthorized, leasePreferences }: Props) {
  const [section, setSection] = useState(() => settingsSectionFromHash(window.location.hash) ?? "general");
  const title = useRef<HTMLHeadingElement>(null);
  const previous = useRef(section);
  const selected = SETTINGS_SECTIONS.find(item => item.id === section)!;
  useEffect(() => {
    const update = () => {
      const next = settingsSectionFromHash(window.location.hash);
      if (!next || next === previous.current) return;
      previous.current = next;
      if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        document.startViewTransition(() => flushSync(() => setSection(next)));
      } else setSection(next);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    document.title = `${selected.label} · Settings · NodeHub`;
    title.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [selected.label]);

  const available = session.lunaSettingsAvailable === true || session.demo === true;
  const privateBeta = typeof window !== "undefined" && window.location.hostname === "beta.unetworknodes.io";
  const knowledgeAvailable = session.demo === true || (session.supportKnowledgeAvailable ?? session.lunaSettingsAvailable === true);
  return <div className="settings-pages">
    <nav className="settings-navigation" aria-label="Settings navigation">
      {SETTINGS_SECTIONS.map(item => <a key={item.id} href={`#/settings/${item.id}`} aria-current={section === item.id ? "page" : undefined}>{item.label}</a>)}
    </nav>
    <section className="settings-page" aria-labelledby="settings-page-title">
      <header className="settings-page-heading"><h2 ref={title} id="settings-page-title" tabIndex={-1}>{selected.label}</h2><p>{selected.description}</p></header>
      <Suspense fallback={<p className="panel-note" role="status">Loading settings…</p>}>
        {section === "general" ? <>
          <div className="settings-theme-row"><div><h3>Appearance</h3><p className="panel-note">Saved in this browser.</p></div><div className="settings-theme-options" role="group" aria-label="Theme"><Button size="sm" variant={theme === "light" ? "default" : "ghost"} aria-pressed={theme === "light"} onClick={() => { if (theme !== "light") onToggleTheme(); }}>Light</Button><Button size="sm" variant={theme === "dark" ? "default" : "ghost"} aria-pressed={theme === "dark"} onClick={() => { if (theme !== "dark") onToggleTheme(); }}>Dark</Button></div></div>
          <AccentColorSettings value={accent} onChange={onAccentColorChange} onReset={onAccentColorReset} />
        </> : section === "account" ? <><AccountPlanSummary session={session} /><a className="settings-related-link" href="#/security">Review account security →</a></>
          : section === "lease-preferences" ? leasePreferences
            : section === "suggested-replies" ? privateBeta && session.demo !== true ? <OwnerReplies key={identity} onUnauthorized={onUnauthorized} /> : available ? <Replies demo={session.demo === true} onUnauthorized={onUnauthorized} /> : <p className="state-callout p-4" role="status">AI suggested replies are unavailable for this account. Contact your administrator for access.</p>
              : section === "support-knowledge" ? knowledgeAvailable ? <Knowledge demo={session.demo === true} privateBeta={privateBeta} /> : <p className="state-callout p-4" role="status">Support knowledge is unavailable for this account. Contact your administrator for access.</p>
                : <><Automation identity={identity} demo={session.demo === true} />{session.communityAvailable && <p className="panel-note mt-4">Community cadence and quiet hours are in <a className="underline" href="#/community-manager">Community Manager</a>.</p>}</>}
      </Suspense>
    </section>
  </div>;
}
