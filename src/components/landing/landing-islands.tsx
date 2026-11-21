"use client";

// The landing page is markup only, so Next.js can render it on the server. The
// few interactive pieces live here as small client islands; the Vite build
// renders the same tree on the client, so both front doors share one page.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "../ui/button";
import { ThemeToggle } from "../theme-toggle";
import { getAccountSession, startDemoSession } from "../../lib/session";
import { isDemoSession, type DemoState } from "../../lib/public-entry";

type DemoContextValue = { demoState: DemoState; enterDemo: () => void };

const DemoContext = createContext<DemoContextValue>({ demoState: "idle", enterDemo: () => {} });

/**
 * Open the workspace. A hash href (`#/overview`, the Vite build) switches the
 * single-page app in place; a path (`/overview`, Next.js) is a document
 * navigation. Never an absolute or protocol-relative URL.
 */
export function openWorkspace(href: string) {
  if (href.startsWith("#/")) window.location.hash = href.slice(1);
  else if (href.startsWith("/") && !href.startsWith("//")) window.location.assign(href);
}

export function LandingDemoProvider({ workspaceHref, children }: { workspaceHref: string; children: ReactNode }) {
  const [demoState, setDemoState] = useState<DemoState>("idle");
  const demoController = useRef<AbortController | null>(null);
  useEffect(() => () => demoController.current?.abort(), []);

  const enterDemo = async () => {
    if (demoController.current) return;
    const controller = new AbortController();
    demoController.current = controller;
    setDemoState("loading");
    try {
      // The BFF owns demo sessions. The browser receives an HttpOnly, same-origin
      // demo cookie and the workspace then reads synthetic data through the same
      // routes it uses for a real account. Never invent client-side fixtures or
      // initiate a wallet request from the public page.
      const session = await startDemoSession(controller.signal);
      if (controller.signal.aborted) return;
      if (isDemoSession(session)) openWorkspace(workspaceHref);
      else setDemoState("unavailable");
    } catch {
      if (!controller.signal.aborted) setDemoState("error");
    } finally {
      if (demoController.current === controller) demoController.current = null;
    }
  };

  return <DemoContext.Provider value={{ demoState, enterDemo: () => void enterDemo() }}>{children}</DemoContext.Provider>;
}

export function DemoButton({ label, variant, className, withArrow = false }: { label: string; variant?: "ghost"; className?: string; withArrow?: boolean }) {
  const { demoState, enterDemo } = useContext(DemoContext);
  const loading = demoState === "loading";
  return <Button variant={variant} className={className} onClick={enterDemo} disabled={loading}>
    {loading ? "Opening demo…" : label}{withArrow && <ArrowRight size={16} aria-hidden="true" />}
  </Button>;
}

function demoStatusText(demoState: DemoState) {
  if (demoState === "unavailable") return "The demo is not available on this deployment. Open NodeHub to connect your account.";
  if (demoState === "error") return "The demo could not open. Try again, or open NodeHub.";
  if (demoState === "loading") return "Preparing the synthetic demo workspace…";
  return "";
}

export function DemoStatus() {
  const { demoState } = useContext(DemoContext);
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (demoState === "unavailable" || demoState === "error") {
      statusRef.current?.focus({ preventScroll: true });
      statusRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [demoState]);
  return <p className="landing-demo-status" ref={statusRef} tabIndex={-1} role="status" aria-live="polite">{demoStatusText(demoState)}</p>;
}

/**
 * The stored theme is only known in the browser. Rendering the toggle before
 * mount would hydrate a light-theme button over a dark page, so the server and
 * the first client render share a same-size placeholder.
 */
export function LandingThemeToggle() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <span className="landing-theme-placeholder" aria-hidden="true" />;
  return <ThemeToggle />;
}

/**
 * Next.js only: the landing page is server-rendered for everyone, so a visitor
 * who is already signed in is sent on to the workspace once the session check
 * answers (the Vite build waits for that check before drawing the page).
 */
export function LandingSessionRedirect({ workspaceHref }: { workspaceHref: string }) {
  useEffect(() => {
    const controller = new AbortController();
    void getAccountSession(controller.signal).then(session => {
      if (!controller.signal.aborted && session.authenticated && !isDemoSession(session)) openWorkspace(workspaceHref);
    }).catch(() => { /* The public page stays usable; sign-in reports its own errors. */ });
    return () => controller.abort();
  }, [workspaceHref]);
  return null;
}
