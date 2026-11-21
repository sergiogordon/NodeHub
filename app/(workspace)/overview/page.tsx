import { sectionMetadata } from "../workspace-sections";
import { ServerReads } from "../server-reads";

export const metadata = sectionMetadata("overview");

// Overview opens on the account summary and the first statistics page. Both
// are read on the server per visitor and stream in behind the prerendered frame.
const OVERVIEW_READS = ["/api/dashboard/summary", "/api/statistics?page=1"] as const;

export default function Page() {
  return <ServerReads paths={OVERVIEW_READS} />;
}
