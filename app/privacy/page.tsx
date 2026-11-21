import { LEGAL_METADATA, LegalPage } from "../../src/components/legal/legal-page";
import { publicPageMetadata } from "../site-metadata";

export const metadata = publicPageMetadata({ ...LEGAL_METADATA.privacy, path: "/privacy" });

export default function Page() {
  return <LegalPage documentId="privacy" />;
}
