import { Component, type ReactNode } from "react";

/** Last-resort fallback when the workspace bundle fails to load or render. */
export class WorkspaceBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="p-6"><h1>NodeHub could not open</h1><p>Check your connection and reload to try again. A newer version may be available.</p><button className="ui-button mt-4" onClick={() => window.location.reload()}>Reload NodeHub</button><p className="mt-4"><a href="/">Return to NodeHub home</a></p></main>;
    return this.props.children;
  }
}

export function WorkspaceOpening() {
  return <main className="p-6" aria-busy="true"><p role="status">Opening NodeHub…</p></main>;
}
