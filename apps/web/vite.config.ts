import { defineConfig } from "vite";
import { resolve } from "node:path";

// Frontend development runs on :5173, while API requests are forwarded to :3100.
// `npm run dev` passes other ports here when those are busy (see scripts/local-preview.mts).
const webPort = Number(process.env.CINEZO_WEB_PORT ?? 5173);
const apiTarget = `http://127.0.0.1:${process.env.CINEZO_API_PORT ?? 3100}`;
export default defineConfig({
  root: resolve(import.meta.dirname),
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: true,
    proxy: {
      "/api/v1": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // React + router + query change rarely: keep them in their own long-cached file.
        manualChunks(id: string) {
          if (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|@tanstack)[\\/]/.test(id)) return "vendor";
        },
      },
    },
  },
});
