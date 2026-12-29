import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    // Files run one after another, because the database tests share one database.
    fileParallelism: false,
    // The database tests need DATABASE_URL. They delete and rebuild the demo company.
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
  },
});
