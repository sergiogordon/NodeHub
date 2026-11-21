import { NOT_FOUND_METADATA, NotFoundPage } from "../src/components/not-found-page";
import { publicPageMetadata } from "./site-metadata";

export const metadata = publicPageMetadata(NOT_FOUND_METADATA);

// Unknown paths answer 404 with the branded page (what dist/404.html did on the
// Vite front door), now rendered on the server.
export default function NotFound() {
  return <NotFoundPage />;
}
