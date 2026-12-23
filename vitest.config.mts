import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL } from "./test/database-url.mts";

/**
 * Points every test at a dedicated `finance_test` database on the same
 * Postgres from `docker-compose.dev.yml` (`pnpm db:up`), never the dev
 * database. `test/global-setup.ts` creates it and runs migrations before any
 * test file imports `@/lib/db`. `test/database-url.ts` decides which host
 * that Postgres is on.
 */

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      // Lets the real auth server initialise (the MCP plugins parse the base
      // URL at startup) in tests that exercise it or import code that does.
      BETTER_AUTH_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0000",
    },
    testTimeout: 15_000,
    exclude: ["**/node_modules/**", "**/.kilo/**", "**/dist/**"],
    // Queue tests exercise real row locks (FOR UPDATE SKIP LOCKED) against one
    // shared Postgres; running files in parallel workers would let two files'
    // truncations race each other.
    fileParallelism: false,
  },
});
