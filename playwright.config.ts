import { defineConfig, devices } from "@playwright/test";
import { e2eFile } from "./scripts/e2e-db.ts";

const NO_GOOGLE = { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" }; // tests use the stand-in sign-in page, even when .env.local has a key
const PEPPER = "e2e-pepper-e2e-pepper-e2e-pepper-e2e-pepper";
export const E2E = { photos: "data/e2e-demo-photos", url: "http://localhost:3100", emptyUrl: "http://localhost:3101" };

export default defineConfig({
  testDir: "e2e",
  workers: 1, // tests share a database
  use: {
    baseURL: E2E.url,
    permissions: ["camera"],
    // E2E_BROWSER: a Chromium already on this computer, instead of `npx playwright install chromium`.
    launchOptions: { executablePath: process.env.E2E_BROWSER, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] }, // fake front camera
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /kiosk|new-install/ },
    { name: "ipad", use: { ...devices["iPad (gen 7) landscape"], browserName: "chromium" }, testMatch: /kiosk/ },
    { name: "new-install", use: { ...devices["Desktop Chrome"], baseURL: E2E.emptyUrl }, testMatch: /new-install/ },
  ],
  // Own servers, build folders and throwaway databases, so tests run alongside `npm run dev`.
  webServer: [
    {
      command: "node scripts/e2e-db.ts && npx next dev -p 3100",
      url: E2E.url, reuseExistingServer: false, timeout: 180_000,
      env: { NEXT_DIST_DIR: ".next-e2e", DATABASE: "sqlite", DATABASE_PATH: e2eFile("demo"), PHOTOS_PATH: E2E.photos, PIN_PEPPER: PEPPER, JOBS: "off", ...NO_GOOGLE },
    },
    {
      command: "node scripts/e2e-db.ts empty && npx next dev -p 3101",
      url: E2E.emptyUrl, reuseExistingServer: false, timeout: 180_000,
      env: { NEXT_DIST_DIR: ".next-e2e-empty", DATABASE: "sqlite", DATABASE_PATH: e2eFile("empty"), PHOTOS_PATH: "data/e2e-empty-photos", PIN_PEPPER: PEPPER, JOBS: "off", ...NO_GOOGLE },
    },
  ],
});
