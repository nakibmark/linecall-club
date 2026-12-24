import { defineConfig } from "vitest/config";
import base from "./vitest.config.mjs";

/**
 * Checks against the real production server (`npm run test:runtime`). They need
 * a finished `next build`, so they stay out of `npm test`.
 */
export default defineConfig({
  resolve: base.resolve,
  test: {
    include: ["test/runtime/**/*.runtime.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
    // Safari can only be driven by one test file at a time.
    fileParallelism: process.env.BROWSER !== "safari",
  },
});
