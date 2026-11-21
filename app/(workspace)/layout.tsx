import type { ReactNode } from "react";
import { WorkspaceApp } from "./workspace-app";
import { WorkspaceFrame } from "./workspace-frame";

// One layout for every workspace route. The client workspace mounts here, so it
// (session, wallet, caches, navigation) survives moves between /overview,
// /nodes, …; the pages themselves only name the section.
export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <>
    <WorkspaceApp frame={<WorkspaceFrame />} />
    {children}
  </>;
}
