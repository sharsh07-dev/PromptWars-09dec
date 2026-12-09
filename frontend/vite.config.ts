import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "pwa-192x192.png", "pwa-512x512.png"],
      manifest: {
        name: "SignalDesk — Autonomous AI Equity Research Desk",
        short_name: "SignalDesk",
        description:
          "Evidence-first Indian equity research, multi-agent debate, calibrated forecasts, and paper portfolio.",
        theme_color: "#020617",
        background_color: "#020617",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico}"],
        runtimeCaching: [
          {
            // Never cache live quotes or market overview as current (PRD Section 20)
            urlPattern: ({ url }) =>
              url.pathname.startsWith("/api/v1/market/quote") ||
              url.pathname.startsWith("/api/v1/market/overview") ||
              url.pathname.startsWith("/api/v1/market/indices"),
            handler: "NetworkOnly",
          },
          {
            // Allow offline reading of previously visited research reports & evidence
            urlPattern: ({ url }) =>
              url.pathname.startsWith("/api/v1/research/runs") ||
              url.pathname.startsWith("/api/v1/evidence/"),
            handler: "NetworkFirst",
            options: {
              cacheName: "signaldesk-research-cache",
              expiration: {
                maxEntries: 30,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/health": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
});
