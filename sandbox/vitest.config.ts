import { defineConfig } from "vitest/config";

// Printed from the main process: Vitest hides console output written while it collects
// test files, so the warning in the integration suite alone would not be seen.
if (process.env.SKIP_DB_TESTS === "1") {
  console.warn("\n⚠ SKIP_DB_TESTS=1: the PostgreSQL integration tests are SKIPPED.\n");
}

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Integration files share one database; run files one at a time.
    fileParallelism: false,
  },
});
