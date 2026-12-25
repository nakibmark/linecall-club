import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.mjs";

const OTHER_BROWSER = !!process.env.BROWSER && process.env.BROWSER !== "firefox";

/**
 * Checks against the real production server (`npm run test:runtime`). They need
 * a finished `next build`, so they stay out of `npm test`.
 */
export default defineConfig({
  resolve: base.resolve,
  test: {
    include: ["test/runtime/**/*.runtime.ts"],
    // These only talk to the server, so once, along with Firefox, is enough.
    exclude: OTHER_BROWSER ? ["**/clean-logs.runtime.ts", "**/dev-insights.runtime.ts"] : [],
    globalSetup: base.test?.globalSetup,
    testTimeout: 60000,
    hookTimeout: 60000,
    // Each file runs a browser and a server of its own, so one for every core
    // (what Vitest does) has them all waiting for each other.
    maxWorkers: Math.max(3, Math.floor(availableParallelism() * 0.6)),
    // Safari can only be driven by one test file at a time.
    fileParallelism: process.env.BROWSER !== "safari",
  },
});
