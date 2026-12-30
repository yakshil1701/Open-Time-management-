import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Browser tests run their own server and database next to your dev server (see playwright.config.ts).
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // The dev badge sat on top of the sidebar Sign out button. Build errors still show without it.
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    // The service worker must always be re-checked so kiosk updates reach the iPad.
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] }];
  },
};

export default nextConfig;
