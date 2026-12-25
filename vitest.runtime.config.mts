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
    execArgv: base.test?.execArgv,
    include: ["test/runtime/**/*.runtime.ts"],
    // These only talk to the server, so once, along with Firefox, is enough.
    exclude: OTHER_BROWSER ? ["**/clean-logs.runtime.ts", "**/dev-insights.runtime.ts"] : [],
    globalSetup: base.test?.globalSetup,
    testTimeout: 60000,
    hookTimeout: 60000,
    // Safari can only be driven by one test file at a time.
    fileParallelism: process.env.BROWSER !== "safari",
  },
});
