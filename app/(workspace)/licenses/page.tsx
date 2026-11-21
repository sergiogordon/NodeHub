import { sectionMetadata } from "../workspace-sections";
import { ServerReads } from "../server-reads";

export const metadata = sectionMetadata("licenses");

// Pending license rewards are read on the server per visitor and stream in
// behind the prerendered frame. The license catalog itself stays a browser
// read: which request it makes (`view=head`, `since=…`, or a full read)
// depends on the catalog this browser already holds in IndexedDB.
const LICENSES_READS = ["/api/licenses/pending-rewards"] as const;

export default function Page() {
  return <ServerReads paths={LICENSES_READS} />;
}
