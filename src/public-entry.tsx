import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { LandingPage } from "./components/landing/landing-page";
import { CookieConsentBanner } from "./components/cookie-consent";
import { LegalPage } from "./components/legal/legal-page";
import { NotFoundPage } from "./components/not-found-page";
import { getAccountSession, startDemoSession } from "./lib/session";
import { isDemoSession, isWorkspaceHash, publicRouteForPathname, type DemoState, type PublicRoute } from "./lib/public-entry";
import { applyPublicMetadata, HOME_METADATA } from "./lib/public-metadata";

// Keep provider readers, wallet hooks, and workspace components off the public path.
const Workspace = lazy(() => import("./App").then(module => ({ default: module.App })));

class WorkspaceBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="p-6"><h1>NodeHub could not open</h1><p>Check your connection and reload to try again. A newer version may be available.</p><button className="ui-button mt-4" onClick={() => window.location.reload()}>Reload NodeHub</button><p className="mt-4"><a href="/">Return to NodeHub home</a></p></main>;
    return this.props.children;
  }
}

function PublicHome() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [demoState, setDemoState] = useState<DemoState>("idle");
  const demoController = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    // Unknown authentication must not reveal example account captures.
    void getAccountSession(controller.signal).then(session => {
      if (!controller.signal.aborted) {
        setAuthenticated(session.authenticated && !isDemoSession(session));
        if (session.authenticated && !isDemoSession(session)) window.location.hash = "/overview";
      }
    }).catch(() => { if (!controller.signal.aborted) setSessionUnavailable(true); }).finally(() => { if (!controller.signal.aborted) setCheckingSession(false); });
    return () => { controller.abort(); demoController.current?.abort(); };
  }, []);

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
      if (isDemoSession(session)) window.location.hash = "/overview";
      else setDemoState("unavailable");
    } catch {
      if (!controller.signal.aborted) setDemoState("error");
    } finally {
      if (demoController.current === controller) demoController.current = null;
    }
  };

  if (checkingSession || authenticated) return <main className="p-6" aria-busy="true"><p role="status">Opening NodeHub…</p></main>;
  if (sessionUnavailable) return <main className="p-6"><h1>Account status is unavailable</h1><p>Reload to reconnect and open your account.</p><button className="ui-button mt-4" onClick={() => window.location.reload()}>Reload NodeHub</button></main>;
  return <LandingPage authenticated={false} demoState={demoState} onDemo={enterDemo} />;
}

export function PublicEntry() {
  const privateBeta = window.location.hostname === "beta.unetworknodes.io";
  const [publicRoute, setPublicRoute] = useState<PublicRoute>(() => publicRouteForPathname(window.location.pathname));
  const [workspace, setWorkspace] = useState(() => isWorkspaceHash(window.location.hash));
  // The home path owns this metadata whether it draws the landing page or the
  // workspace, so a popstate back to `/` cannot leave the previous route's
  // title, description, or canonical in place.
  useEffect(() => {
    if (publicRoute === "home") applyPublicMetadata(HOME_METADATA);
  }, [publicRoute]);
  useEffect(() => {
    const onHashChange = () => setWorkspace(isWorkspaceHash(window.location.hash));
    const onPathChange = () => setPublicRoute(publicRouteForPathname(window.location.pathname));
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("popstate", onPathChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("popstate", onPathChange);
    };
  }, []);
  let content;
  if (publicRoute === "privacy") content = <LegalPage documentId="privacy" />;
  else if (publicRoute === "terms") content = <LegalPage documentId="terms" />;
  else if (publicRoute === "not-found") content = <NotFoundPage />;
  else content = workspace || privateBeta
    ? <WorkspaceBoundary><Suspense fallback={<main className="p-6" aria-busy="true"><p role="status">Opening NodeHub…</p></main>}><Workspace /></Suspense></WorkspaceBoundary>
    : <PublicHome />;
  return <><CookieConsentBanner />{content}</>;
}
