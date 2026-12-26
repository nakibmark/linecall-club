import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    runDir: string;
  }
}

/** Starts keeper-process.mjs, which stops what the tests started once this process is gone. */
export function startKeeper() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "linecall-run-"));
  mkdirSync(path.join(dir, "running"));
  // In a process group of its own, so Ctrl-C and time limits don't take it down with the run.
  const keeper = spawn(process.execPath, [path.join(import.meta.dirname, "keeper-process.mjs"), dir], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
  const exited = new Promise<void>((resolve) => keeper.once("exit", () => resolve()));
  return {
    dir,
    async finish() {
      keeper.stdin.end();
      await exited;
    },
  };
}

/** Has the keeper stop this process if the run ends without doing so. `dir` is the run's folder. */
export function keep(dir: string, child: ChildProcess) {
  if (child.pid === undefined) return; // It didn't start.
  const file = path.join(dir, "running", String(child.pid));
  writeFileSync(file, "");
  // The system gives the number to another process later, which isn't ours to stop.
  child.once("exit", () => rmSync(file, { force: true }));
}

/** Vitest's global setup for the browser checks. Tests put their own folders in `inject("runDir")`. */
export default function setup(project: TestProject) {
  const { dir, finish } = startKeeper();
  project.provide("runDir", dir);
  return finish;
}
