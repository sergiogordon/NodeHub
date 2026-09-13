import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { DesignGallery } from "./design/gallery";

const isDesignRoute = (hash: string) => hash.startsWith("#/design");

function Root() {
  const [design, setDesign] = useState(() => isDesignRoute(typeof window === "undefined" ? "" : window.location.hash));
  useEffect(() => {
    const update = () => setDesign(isDesignRoute(window.location.hash));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return design ? <DesignGallery /> : <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
