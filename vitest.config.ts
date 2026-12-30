import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    // Files run one after another, because the database tests share the
    // database in TEST_DATABASE_URL. They delete and rebuild the demo company in it.
    fileParallelism: false,
    // One rebuild of the demo company runs 18 months of history and takes about five seconds.
    testTimeout: 20_000,
  },
});
