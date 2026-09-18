import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { PublicEntry } from "./public-entry";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PublicEntry />
  </StrictMode>,
);
