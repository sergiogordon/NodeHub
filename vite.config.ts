import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // An inline config stops Vite from loading postcss.config.mjs, which exists
  // for the Next.js build; Tailwind already runs here through @tailwindcss/vite.
  css: { postcss: { plugins: [] } },
  server: {
    proxy: {
      "/api": {
        target: process.env.VITE_BFF_URL ?? "http://127.0.0.1:8787",
        changeOrigin: false,
      },
    },
  },
});
