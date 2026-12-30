import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig(({ mode }) => ({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 15_000, // headroom on a busy machine; seeded tests use a snapshot (src/server/test-db.ts)
    env: {
      PIN_PEPPER: "test-pepper-test-pepper-test-pepper-0123", SHARED_ADMIN_EMAIL: "helpdesk@demo.test",
      TEST_DB: mode === "sqlite" ? "sqlite" : "memory",
    },
  },
}));
