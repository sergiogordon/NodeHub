import { setWorkspaceRoutingMode } from "../../src/lib/workspace-location";

// The Next.js front door addresses the workspace by path (`/nodes?window=7d`),
// never by hash. Set at module load so the server render, the static frame and
// the client workspace all build the same links. Only Next.js imports this
// module; the Vite build keeps the default hash mode.
setWorkspaceRoutingMode("path");
