import { useEffect, useRef, useState, type ReactNode } from "react";
import { Activity, ArrowLeftRight, ChevronLeft, CircleDot, FileKey2, Gift, LayoutDashboard, ListChecks, LogOut, Menu, MessageSquare, Network, PackageOpen, ReceiptText, RefreshCw, Settings2, ShieldCheck, Ticket, TrendingUp, UserRound, WalletCards, UsersRound, X } from "lucide-react";
import { BrandMark } from "./brand-mark";
import { Button } from "./ui/button";
import { ConnectionStatus } from "./account-connection";
import { ThemeToggle } from "./theme-toggle";
import { DASHBOARD_NAVIGATION, DASHBOARD_PAGES, type DashboardPage } from "../lib/navigation";
import type { ConnectionPresentation } from "../lib/connection-state";
import { operatorContextHref, useOperatorContext, type OperatorContext } from "../lib/operator-context";
import { OperatorContextBar } from "./operator-context-bar";
import type { Theme } from "../lib/theme";

const icons = { Overview: LayoutDashboard, Nodes: Network, Rewards: Gift, Trends: TrendingUp, Insights: Activity, Tasks: ListChecks, "License Pass": PackageOpen, Messages: MessageSquare, "Community Manager": UsersRound, "Network Incentives": Ticket, Bridge: ArrowLeftRight, Account: UserRound, Billing: ReceiptText, Licenses: FileKey2, Security: ShieldCheck, Settings: Settings2 };

function NavigationLinks({ active, onNavigate, collapsed = false, context, communityAvailable = false }: { communityAvailable?: boolean; active: DashboardPage; onNavigate?: () => void; collapsed?: boolean; context: OperatorContext }) {
  return <nav aria-label="Primary navigation" className="space-y-1">
    {DASHBOARD_NAVIGATION.map(group => <div key={group.label} className="nav-group">
      {!collapsed && <p className="nav-section-label mb-2 mt-5 first:mt-0">{group.label}</p>}
      <div className="space-y-1">{group.pages.filter(page => page.name !== "Community Manager" || communityAvailable).map(({ name, href }) => {
        const Icon = icons[name];
        return <a key={name} href={operatorContextHref(href, context)} onClick={onNavigate} title={collapsed ? name : undefined} aria-label={name} aria-current={active === name ? "page" : undefined}
          className={"nav-link flex min-h-11 items-center gap-3 px-3 py-2 font-medium " + (active === name ? "nav-link-active" : "")}>
          <Icon size={20} className="shrink-0" aria-hidden="true" />{!collapsed && name}
        </a>;
      })}</div>
    </div>)}
  </nav>;
}

function Brand() {
  return <div className="brand-lockup flex items-center gap-3"><span className="brand-mark"><BrandMark /></span><div><p className="brand-name">NodeHub</p><p className="brand-subtitle mt-1">Operator console</p></div></div>;
}

type ShellProps = {
  active: DashboardPage;
  communityAvailable?: boolean;
  connection: ConnectionPresentation;
  walletLabel: string;
  authenticated: boolean;
  busy: boolean;
  loading: boolean;
  onLogout: () => void;
  onConnect: () => void;
  onRefresh: () => Promise<void>;
  demoMode: boolean;
  theme?: Theme;
  onToggleTheme?: () => void;
  children: ReactNode;
};

export function DashboardShell({ active, connection, walletLabel, authenticated, busy, loading, onLogout, onConnect, onRefresh, demoMode, theme, onToggleTheme, communityAvailable = false, children }: ShellProps) {
  const { context } = useOperatorContext();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState("");
  const refreshPending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const mobileWasOpen = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef(active);
  const page = DASHBOARD_PAGES.find(page => page.name === active)!;

  useEffect(() => {
    const element = dialog.current;
    if (mobileOpen) {
      mobileWasOpen.current = true;
      if (element && !element.open) element.showModal();
    } else {
      if (element?.open) element.close();
      if (mobileWasOpen.current) {
        mobileWasOpen.current = false;
        document.querySelector<HTMLButtonElement>('[aria-label="Open navigation"]')?.focus({ preventScroll: true });
      }
    }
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

  return <div className="app-shell min-h-screen text-[var(--text)]">
    <a href="#main-content" className="skip-link" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
    <div className="shell-layout flex min-h-screen">
      <aside className={"nav-rail sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r lg:flex" + (collapsed ? " is-collapsed" : "")}>
        <div className="sidebar-brand-row">{!collapsed && <Brand />}<Button variant="ghost" size="icon" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}><ChevronLeft size={18} className={collapsed ? "rotate-180" : ""} aria-hidden="true" /></Button></div>
        <div className="sidebar-links"><NavigationLinks communityAvailable={communityAvailable} active={active} context={context} collapsed={collapsed} /></div>
        <div className={"sidebar-account mt-auto space-y-4 px-5 py-5" + (collapsed ? " sr-only" : "")}>
          <div className="session-panel">
            <p className="session-label">Session</p>
            <p className="session-wallet">{walletLabel}</p>
            <ConnectionStatus state={connection} className="mt-3 text-xs font-semibold" />
          </div>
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
        <div className="mt-8"><NavigationLinks communityAvailable={communityAvailable} active={active} context={context} onNavigate={() => {
          setMobileOpen(false);
          window.requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
        }} /></div>
      </dialog>
      <div className="min-w-0 flex-1">
        <header className="topbar flex min-h-16 items-center justify-between gap-3 border-b px-5 md:px-8">
          <Button variant="ghost" size="icon" className="shrink-0 lg:hidden" aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu aria-hidden="true" /></Button>
          <p className="topbar-context hidden md:flex">Node operator console</p>
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
            {demoMode && <span className="status-badge status-badge-demo" title="This dashboard is using synthetic fixture data"><CircleDot size={13} aria-hidden="true" />Demo data</span>}
            <span className="hidden items-center gap-1.5 text-xs text-[var(--text-subtle)] lg:flex"><span className={"status-dot " + (demoMode || authenticated ? "status-dot-live" : "status-dot-warning")} aria-hidden="true" />{demoMode ? "Local fixture" : authenticated ? "Unetwork" : "Awaiting sign-in"}</span>
            {theme && onToggleTheme ? <ThemeToggle theme={theme} onToggle={onToggleTheme} /> : <ThemeToggle />}<div className="min-w-0 text-right">
              <ConnectionStatus state={connection} className="text-xs font-semibold" />
              <p className="topbar-wallet mt-1 max-w-64">{walletLabel}</p>
            </div>{authenticated ? <Button size="sm" variant="outline" onClick={onLogout} disabled={busy} aria-label={demoMode ? "Exit demo session" : "Sign out of Unetwork"}><LogOut size={15} aria-hidden="true" /><span className="hidden sm:inline">{demoMode ? "Exit demo" : "Sign out"}</span></Button> : <Button size="sm" onClick={onConnect} disabled={busy} aria-label="Connect wallet"><WalletCards size={15} aria-hidden="true" /><span className="hidden sm:inline">Connect wallet</span></Button>}</div>
        </header>
        <main id="main-content" className={"main-content mx-auto " + (active === "Tasks" || active === "Licenses" ? "main-content-dense px-5 pt-4 pb-5 md:px-8 md:pt-5" : "p-5 md:p-8")}>
          <div className={active === "Messages" && authenticated ? "sr-only" : "page-intro flex items-start justify-between gap-4 " + (active === "Tasks" || active === "Licenses" ? "page-intro-dense mb-3" : "mb-6")}>
            <div className="min-w-0"><h1 ref={heading} tabIndex={-1} className="page-heading" title={page.description}>{active}</h1><p className={active === "Tasks" || active === "Licenses" ? "sr-only" : "page-description mt-2"}>{page.description}</p></div>
            <div className="page-actions shrink-0 text-right"><Button variant="outline" size="sm" onClick={refresh} disabled={loading || busy || refreshing} aria-label={authenticated ? "Refresh account" : "Check connection"}>
              <RefreshCw size={15} aria-hidden="true" className={loading || refreshing ? "animate-spin" : ""} /><span className="hidden sm:inline">{authenticated ? "Refresh" : "Check connection"}</span>
            </Button><p role="status" className="sr-only">{refreshing ? "Checking connection…" : refreshMessage}</p></div>
          </div>
          {!["Settings", "Security", "Account", "Billing", "Bridge", "Licenses", "License Pass", "Messages", "Community Manager"].includes(active) && <OperatorContextBar authenticated={authenticated} compact={active === "Overview" || active === "Nodes" || active === "Tasks"} />}
          {children}
          <footer className="shell-footer mt-10 flex flex-wrap justify-between gap-3 pt-4 text-xs"><span>{demoMode ? "Synthetic fixture data · Local demo" : authenticated ? "Account data supplied by Unetwork" : "NodeHub · Network operator dashboard"}</span><span>Nodes, rewards, and licenses in one place</span></footer>
        </main>
      </div>
    </div>
  </div>;
}
