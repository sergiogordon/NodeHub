import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { LandingPage } from "./components/landing/landing-page";
import { getAccountSession, startDemoSession } from "./lib/session";
import { isDemoSession, isWorkspaceHash, type DemoState } from "./lib/public-entry";

// Keep provider readers, wallet hooks, and workspace components off the public path.
const Workspace = lazy(() => import("./App").then(module => ({ default: module.App })));

class WorkspaceBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="p-6"><h1>NodeHub could not open</h1><p>Check your connection and reload to try again.</p><a href="/">Return to NodeHub home</a></main>;
    return this.props.children;
  }
}

function PublicHome() {
  const [authenticated, setAuthenticated] = useState(false);
  const [demoState, setDemoState] = useState<DemoState>("idle");
  const demoController = useRef<AbortController | null>(null);
  useEffect(() => {
    document.title = "NodeHub | Operations for Unetwork Node Operators";
    const controller = new AbortController();
    // A failed session read never prevents browsing the public product page.
    void getAccountSession(controller.signal).then(session => {
      if (!controller.signal.aborted) setAuthenticated(session.authenticated);
    }).catch(() => {});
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

  return <LandingPage authenticated={authenticated} demoState={demoState} onDemo={enterDemo} />;
}

export function PublicEntry() {
  const [workspace, setWorkspace] = useState(() => isWorkspaceHash(window.location.hash));
  useEffect(() => {
    const onHashChange = () => setWorkspace(isWorkspaceHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  return workspace
    ? <WorkspaceBoundary><Suspense fallback={<main className="p-6" aria-busy="true"><p role="status">Opening NodeHub…</p></main>}><Workspace /></Suspense></WorkspaceBoundary>
    : <PublicHome />;
}
