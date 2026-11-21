// The Vite build's single entry: pathname routing for the public pages, hash
// routing (`#/...`) for the workspace. The Next.js front door renders the same
// public components on the server instead (app/), so nothing here may be the
// only place a public page's content or behaviour lives.
import { lazy, Suspense, useEffect, useState } from "react";
import { Analytics } from "@vercel/analytics/react";
import { LandingPage } from "./components/landing/landing-page";
import { CookieConsentBanner } from "./components/cookie-consent";
import { LEGAL_METADATA, LegalPage } from "./components/legal/legal-page";
import { NOT_FOUND_METADATA, NotFoundPage } from "./components/not-found-page";
import { WorkspaceBoundary, WorkspaceOpening } from "./components/workspace-boundary";
import { getAccountSession } from "./lib/session";
import { isDemoSession, isWorkspaceHash, publicRouteForPathname, type PublicRoute } from "./lib/public-entry";
import { applyPublicMetadata, HOME_METADATA } from "./lib/public-metadata";

// Keep provider readers, wallet hooks, and workspace components off the public path.
const Workspace = lazy(() => import("./App").then(module => ({ default: module.App })));

const WORKSPACE_HREF = "#/overview";

function PublicHome() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    // Unknown authentication must not reveal example account captures.
    void getAccountSession(controller.signal).then(session => {
      if (!controller.signal.aborted) {
        setAuthenticated(session.authenticated && !isDemoSession(session));
        if (session.authenticated && !isDemoSession(session)) window.location.hash = "/overview";
      }
    }).catch(() => { if (!controller.signal.aborted) setSessionUnavailable(true); }).finally(() => { if (!controller.signal.aborted) setCheckingSession(false); });
    return () => controller.abort();
  }, []);

  if (checkingSession || authenticated) return <WorkspaceOpening />;
  if (sessionUnavailable) return <main className="p-6"><h1>Account status is unavailable</h1><p>Reload to reconnect and open your account.</p><button className="ui-button mt-4" onClick={() => window.location.reload()}>Reload NodeHub</button></main>;
  return <LandingPage workspaceHref={WORKSPACE_HREF} />;
}

function metadataFor(route: PublicRoute) {
  if (route === "privacy" || route === "terms") return { ...LEGAL_METADATA[route], path: `/${route}` };
  if (route === "not-found") return NOT_FOUND_METADATA;
  return HOME_METADATA;
}

export function PublicEntry() {
  const [publicRoute, setPublicRoute] = useState<PublicRoute>(() => publicRouteForPathname(window.location.pathname));
  const [workspace, setWorkspace] = useState(() => isWorkspaceHash(window.location.hash));
  // Each public path owns its metadata (the home path whether it draws the
  // landing page or the workspace), so a popstate cannot leave the previous
  // route's title, description, or canonical in place.
  useEffect(() => {
    applyPublicMetadata(metadataFor(publicRoute));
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
  else content = workspace
    ? <WorkspaceBoundary><Suspense fallback={<WorkspaceOpening />}><Workspace /></Suspense></WorkspaceBoundary>
    : <PublicHome />;
  return <><CookieConsentBanner />{content}<Analytics /></>;
}
