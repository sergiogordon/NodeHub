import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const authenticatedPreview = {
  name: "authenticated-preview",
  transform(source, id) {
    if (!id.endsWith("/src/App.tsx")) return null;
    return source.replace(/const authenticated = session\.authenticated[^;]+;/, "const authenticated = session.authenticated;");
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), authenticatedPreview],
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8789",
        changeOrigin: false,
      },
    },
  },
});
