import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const apiTarget = process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.png", "arthiq-logo.png", "pwa-192x192.png", "pwa-512x512.png"],
      manifest: {
        name: "ARTHIQ — Autonomous AI Equity Research Desk",
        short_name: "ARTHIQ",
        description:
          "Evidence-first Indian equity research, multi-agent debate, calibrated forecasts, and paper portfolio.",
        theme_color: "#C4EB2B",
        background_color: "#F8F8F8",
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
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: null,
        globPatterns: ["**/*.{js,css,svg,png,ico}"],
        runtimeCaching: [
          {
            // Always hit network first for HTML documents so deploys never pin stale chunk hashes
            urlPattern: ({ request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: {
              cacheName: "arthiq-html-shell",
              networkTimeoutSeconds: 3,
              expiration: {
                maxEntries: 5,
                maxAgeSeconds: 60 * 60 * 24,
              },
            },
          },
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
              cacheName: "arthiq-research-cache",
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
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom", "@tanstack/react-query", "zustand"],
          charts: ["recharts"],
          icons: ["lucide-react"],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/health": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/health": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
