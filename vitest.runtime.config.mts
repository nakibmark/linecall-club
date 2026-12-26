import { availableParallelism, totalmem } from "node:os";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.mjs";

const OTHER_BROWSER = !!process.env.BROWSER && process.env.BROWSER !== "firefox";

/**
 * How many test files run at once. Each has a browser and a server of its own,
 * which take up to about 4 GB. More than five at a time saves a second or two on
 * ten cores, because the longest files set the pace. It mostly takes memory and
 * CPU from whatever else is running. With 16 GB, three leave room for the rest
 * of the system.
 */
const GB = totalmem() / 1024 ** 3;
const AT_ONCE = Math.max(1, Math.min(GB <= 16 ? 3 : 5, availableParallelism() - 1, Math.floor(GB / 4)));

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
    // The lock comes first, so it's given back last, once the keeper has stopped everything.
    globalSetup: ["test/runtime/lock.ts", "test/global-setup.ts", "test/runtime/keeper.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
    // Safari can only be driven by one test file at a time.
    fileParallelism: process.env.BROWSER !== "safari",
    maxWorkers: process.env.BROWSER === "safari" ? 1 : AT_ONCE,
  },
});
