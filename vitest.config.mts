import { defineConfig } from "vitest/config";
import path from "node:path";

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      "server-only": path.resolve(root, "test/server-only-stub.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    // Each file starts Postgres (PGlite, in WebAssembly) in a new process that
    // is gone in seconds. Skip V8's second, optimizing compile of it: that took
    // more time than it saved.
    execArgv: ["--liftoff-only"],
    // Not "threads", though they start faster: with PGlite's WebAssembly in
    // several threads of one process, V8 now and then crashed the whole run
    // ("Check failed: jit_page_->allocations_.erase").
    pool: "forks",
    testTimeout: 30000,
  },
});
