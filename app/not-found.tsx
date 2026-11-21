import { Spa } from "./spa";

// Unknown paths answer 404 and render the SPA, whose pathname router shows the
// branded not-found page (what dist/404.html did on the Vite front door).
export default function NotFound() {
  return <Spa />;
}
