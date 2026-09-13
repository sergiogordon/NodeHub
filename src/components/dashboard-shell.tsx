import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, FileKey2, Gift, LayoutDashboard, LogOut, Menu, Network, RefreshCw, Settings2, ShieldCheck, TrendingUp, X } from "lucide-react";
import { Button } from "./ui/button";
import { ConnectionStatus } from "./account-connection";
import { ThemeToggle } from "./theme-toggle";
import { DASHBOARD_PAGES, type DashboardPage } from "../lib/navigation";
import type { ConnectionPresentation } from "../lib/connection-state";

const icons = { Overview: LayoutDashboard, Nodes: Network, Rewards: Gift, Trends: TrendingUp, Bridge: ArrowLeftRight, Licenses: FileKey2, Security: ShieldCheck, Settings: Settings2 };

function NavigationLinks({ active, onNavigate }: { active: DashboardPage; onNavigate?: () => void }) {
  return <nav aria-label="Primary navigation" className="space-y-1">
    <p className="nav-section-label mb-2">Workspace</p>
    {DASHBOARD_PAGES.map(({ name, href }) => {
      const Icon = icons[name];
      return <a key={name} href={href} onClick={onNavigate} aria-current={active === name ? "page" : undefined}
        className={"nav-link flex min-h-11 items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium " + (active === name ? "nav-link-active" : "")}>
        <Icon size={18} aria-hidden="true" />{name}
      </a>;
    })}
  </nav>;
}

function Brand() {
  return <div className="brand-lockup flex items-center gap-3"><span className="brand-mark"><Network size={19} strokeWidth={2.4} aria-hidden="true" /></span><div><p className="brand-name">NodeHub</p><p className="brand-subtitle mt-1">Operator console</p></div></div>;
}

type ShellProps = {
  active: DashboardPage;
  connection: ConnectionPresentation;
  walletLabel: string;
  authenticated: boolean;
  busy: boolean;
  loading: boolean;
  onLogout: () => void;
  onRefresh: () => Promise<void>;
  children: ReactNode;
};

export function DashboardShell({ active, connection, walletLabel, authenticated, busy, loading, onLogout, onRefresh, children }: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState("");
  const refreshPending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef(active);
  const page = DASHBOARD_PAGES.find(page => page.name === active)!;

  useEffect(() => {
    const element = dialog.current;
    if (mobileOpen && element && !element.open) element.showModal();
    if (!mobileOpen && element?.open) element.close();
  }, [mobileOpen]);
  useEffect(() => {
    const breakpoint = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => { if (breakpoint.matches) setMobileOpen(false); };
    breakpoint.addEventListener("change", closeOnDesktop);
    return () => breakpoint.removeEventListener("change", closeOnDesktop);
  }, []);
  useEffect(() => {
    if (previousPage.current === active) return;
    previousPage.current = active;
    setRefreshMessage("");
    setMobileOpen(false);
    const frame = window.requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active]);

  const refresh = async () => {
    if (refreshPending.current || loading || busy) return;
    refreshPending.current = true;
    setRefreshing(true); setRefreshMessage("");
    try { await onRefresh(); setRefreshMessage(authenticated ? "Refresh requested." : "Connection checked."); }
    catch { setRefreshMessage("Couldn’t refresh. Please try again."); }
    finally { refreshPending.current = false; setRefreshing(false); }
  };

  return <div className="app-shell min-h-screen bg-[var(--app-bg)] text-[var(--text)]">
    <a href="#main-content" className="skip-link" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
    <div className="shell-layout flex min-h-screen">
      <aside className="nav-rail sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r px-4 py-6 lg:flex">
        <Brand /><div className="mt-9"><NavigationLinks active={active} /></div>
        <div className="mt-auto space-y-4 px-3 pt-8">
          <ConnectionStatus state={connection} className="text-xs text-[var(--text-muted)]" />
          <p className="text-xs leading-5 text-[var(--text-subtle)]">Your network, in one place.</p>
        </div>
      </aside>
      <dialog ref={dialog} aria-label="Navigation" className="mobile-navigation" onCancel={() => setMobileOpen(false)} onClose={() => setMobileOpen(false)} onKeyDown={event => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]"));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }} onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) setMobileOpen(false);
      }}>
        <div className="flex items-center justify-between gap-2"><Brand /><Button variant="ghost" size="icon" aria-label="Close navigation" onClick={() => setMobileOpen(false)}><X size={20} aria-hidden="true" /></Button></div>
        <div className="mt-8"><NavigationLinks active={active} onNavigate={() => {
          setMobileOpen(false);
          window.requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
        }} /></div>
      </dialog>
      <div className="min-w-0 flex-1">
        <header className="topbar flex min-h-20 items-center justify-between gap-3 border-b px-5 md:px-8">
          <Button variant="ghost" size="icon" className="shrink-0 lg:hidden" aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu aria-hidden="true" /></Button>
          <p className="topbar-context hidden md:block">Node operator console</p>
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3"><ThemeToggle /><div className="min-w-0 text-right">
            <ConnectionStatus state={connection} className="text-xs font-semibold" />
            <p className="topbar-wallet mt-1 max-w-64">{walletLabel}</p>
          </div>{authenticated && <Button size="sm" variant="outline" onClick={onLogout} disabled={busy} aria-label="Sign out of Unetwork"><LogOut size={15} aria-hidden="true" /><span className="hidden sm:inline">Sign out</span></Button>}</div>
        </header>
        <main id="main-content" className="main-content mx-auto max-w-[1440px] p-5 md:p-8 lg:p-10">
          <div className="page-intro mb-7 flex items-start justify-between gap-4">
            <div className="min-w-0"><h1 ref={heading} tabIndex={-1} className="page-heading text-3xl font-semibold tracking-tight">{active}</h1><p className="page-description mt-2">{page.description}</p></div>
            <div className="page-actions shrink-0 text-right"><Button variant="outline" size="sm" onClick={refresh} disabled={loading || busy || refreshing} aria-label={authenticated ? "Refresh account" : "Check connection"}>
              <RefreshCw size={15} aria-hidden="true" className={loading || refreshing ? "animate-spin" : ""} /><span className="hidden sm:inline">{authenticated ? "Refresh" : "Check connection"}</span>
            </Button><p role="status" className="sr-only">{refreshing ? "Checking connection…" : refreshMessage}</p></div>
          </div>
          {children}
          <footer className="shell-footer mt-8 flex flex-wrap justify-between gap-3 pt-4 text-xs"><span>{authenticated ? "Account data supplied by Unetwork" : "NodeHub · Network operator dashboard"}</span><span>Nodes, rewards, and licenses in one place</span></footer>
        </main>
      </div>
    </div>
  </div>;
}
