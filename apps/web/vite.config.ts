import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev server port 5173 matches the backend CORS_ORIGIN default
// (http://localhost:5173), so cross-origin credentialed fetches work
// without extra configuration in development.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  // CSP allows locally served fonts, not embedded data: URLs.
  build: { outDir: "dist", sourcemap: false, assetsInlineLimit: 0 },
});