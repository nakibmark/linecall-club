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
    // Not "threads", though they start faster: with PGlite's WebAssembly in
    // several threads of one process, V8 now and then crashed the whole run
    // ("Check failed: jit_page_->allocations_.erase").
    pool: "forks",
    // Every test process loads PGlite, and V8 would spend more CPU optimizing
    // its WebAssembly in the background than these short runs ever get back.
    execArgv: ["--liftoff-only"],
    testTimeout: 30000,
    // date-fns is hundreds of small files, which took every test file a third
    // of a second to load. Bundle it once, and keep that in node_modules/.vite.
    deps: { optimizer: { ssr: { enabled: true, include: ["date-fns", "@date-fns/tz"] } } },
  },
});
