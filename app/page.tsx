import { LandingPage } from "../src/components/landing/landing-page";
import { LandingSessionRedirect } from "../src/components/landing/landing-islands";
import { HashWorkspaceGate } from "./hash-workspace-gate";

const WORKSPACE_HREF = "#/overview";

// Server-rendered landing page (metadata comes from the root layout). The demo
// buttons, theme toggle and signed-in redirect are client islands.
export default function Page() {
  return <HashWorkspaceGate>
    <LandingSessionRedirect workspaceHref={WORKSPACE_HREF} />
    <LandingPage workspaceHref={WORKSPACE_HREF} />
  </HashWorkspaceGate>;
}
