import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, FileKey2, Gift, LayoutDashboard, LogOut, Menu, Network, RefreshCw, Settings2, ShieldCheck, X } from "lucide-react";
import { Button } from "./ui/button";
import { ConnectionStatus } from "./account-connection";
import { ThemeToggle } from "./theme-toggle";
import { DASHBOARD_PAGES, type DashboardPage } from "../lib/navigation";
import type { ConnectionPresentation } from "../lib/connection-state";

const icons = { Overview: LayoutDashboard, Nodes: Network, Rewards: Gift, Bridge: ArrowLeftRight, Licenses: FileKey2, Security: ShieldCheck, Settings: Settings2 };

function NavigationLinks({ active, onNavigate }: { active: DashboardPage; onNavigate?: () => void }) {
  return <nav aria-label="Primary navigation" className="space-y-1">
    {DASHBOARD_PAGES.map(({ name, href }) => {
      const Icon = icons[name];
      return <a key={name} href={href} onClick={onNavigate} aria-current={active === name ? "page" : undefined}
        className={"flex min-h-11 items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium " + (active === name ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900")}>
        <Icon size={18} aria-hidden="true" />{name}
      </a>;
    })}
  </nav>;
}

function Brand() {
  return <div className="flex items-center gap-3 px-3"><span className="rounded-xl bg-blue-100 p-2 text-blue-700"><Network size={23} aria-hidden="true" /></span><div><p className="text-lg font-bold">NodeHub</p><p className="text-xs text-slate-600">Node operator console</p></div></div>;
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

  return <div className="min-h-screen bg-[var(--app-bg)] text-[var(--text)]">
    <a href="#main-content" className="skip-link" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-dvh w-[230px] shrink-0 flex-col overflow-y-auto border-r border-[var(--border)] bg-[var(--surface)] px-4 py-6 lg:flex">
        <Brand /><div className="mt-9"><NavigationLinks active={active} /></div>
        <div className="mt-auto space-y-4 px-3 pt-8">
          <ConnectionStatus state={connection} className="text-xs text-slate-600" />
          <p className="text-xs leading-5 text-slate-600">Your network, in one place.</p>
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
        <header className="flex min-h-20 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-5 md:px-8">
          <Button variant="ghost" size="icon" className="shrink-0 lg:hidden" aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu aria-hidden="true" /></Button>
          <p className="hidden text-xs font-medium uppercase tracking-widest text-slate-600 md:block">Node operator console</p>
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3"><ThemeToggle /><div className="min-w-0 text-right">
            <ConnectionStatus state={connection} className="text-xs font-semibold" />
            <p className="mt-1 max-w-64 text-xs text-slate-600">{walletLabel}</p>
          </div>{authenticated && <Button size="sm" variant="outline" onClick={onLogout} disabled={busy} aria-label="Sign out of Unetwork"><LogOut size={15} aria-hidden="true" /><span className="hidden sm:inline">Sign out</span></Button>}</div>
        </header>
        <main id="main-content" className="mx-auto max-w-[1440px] p-5 md:p-8 lg:p-10">
          <div className="mb-7 flex items-start justify-between gap-4">
            <div className="min-w-0"><h1 ref={heading} tabIndex={-1} className="page-heading text-3xl font-semibold tracking-tight">{active}</h1><p className="mt-2 text-sm leading-6 text-slate-600">{page.description}</p></div>
            <div className="shrink-0 text-right"><Button variant="outline" size="sm" onClick={refresh} disabled={loading || busy || refreshing} aria-label={authenticated ? "Refresh account" : "Check connection"}>
              <RefreshCw size={15} aria-hidden="true" className={loading || refreshing ? "animate-spin" : ""} /><span className="hidden sm:inline">{authenticated ? "Refresh" : "Check connection"}</span>
            </Button><p role="status" className="sr-only">{refreshing ? "Checking connection…" : refreshMessage}</p></div>
          </div>
          {children}
          <footer className="mt-8 flex flex-wrap justify-between gap-3 text-xs text-slate-600"><span>{authenticated ? "Account data supplied by Unetwork" : "NodeHub · Network operator dashboard"}</span><span>Nodes, rewards, and licenses in one place</span></footer>
        </main>
      </div>
    </div>
  </div>;
}
