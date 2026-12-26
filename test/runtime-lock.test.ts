import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { needsLock } from "./runtime/lock";

it("is for Macs, except the ones GitHub hosts", () => {
  expect(needsLock("darwin", {})).toBe(true);
  expect(needsLock("darwin", { CI: "true" })).toBe(true);
  expect(needsLock("darwin", { CI: "true", RUNNER_ENVIRONMENT: "self-hosted" })).toBe(true);
  expect(needsLock("darwin", { CI: "true", RUNNER_ENVIRONMENT: "github-hosted" })).toBe(false);
  expect(needsLock("linux", {})).toBe(false);
});

/** A stand-in for a test run: it takes the lock, says so, and gives it back when told to, but keeps running. */
const RUN = `
  import { spawn } from "node:child_process";
  import { takeLock } from ${JSON.stringify(path.join(import.meta.dirname, "runtime/lock.ts"))};
  // What Vitest does when it's told to stop.
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  const release = await takeLock(process.argv[1], console.log);
  const child = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  console.log("locked, child " + child.pid);
  process.stdin.once("data", () => { release(); console.log("released"); });
`;

describe.runIf(process.platform === "darwin")("the lock", () => {
  let dir: string;
  let runs: ChildProcess[];
  let leftovers: number[];
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "linecall-lock-"));
    runs = [];
    leftovers = [];
  });
  afterEach(() => {
    for (const run of runs) run.kill("SIGKILL");
    for (const pid of leftovers) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  function start() {
    const run = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", RUN, path.join(dir, "folder/lock")], { stdio: ["pipe", "pipe", "inherit"] });
    runs.push(run);
    let printed = "";
    run.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      printed += chunk;
      const child = chunk.match(/child (\d+)/);
      if (child) leftovers.push(Number(child[1]));
    });
    return {
      run,
      printed: () => printed,
      says: (text: string) => vi.waitFor(() => expect(printed).toContain(text), 10_000),
    };
  }

  it("makes a second run wait, says for whom, and lets it start when the first is done", async () => {
    const first = start();
    await first.says("locked");
    const second = start();
    await second.says(`Waiting for other browser checks to finish: process ${first.run.pid} in ${process.cwd()}`);
    expect(second.printed()).not.toContain("locked");
    first.run.stdin.write("done\n");
    await second.says("locked");
  });

  it.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)("is free after the run that has it gets %s, even if something it started is still going", async (signal) => {
    const first = start();
    await first.says("locked");
    const second = start();
    await second.says("Waiting");
    first.run.kill(signal);
    await second.says("locked");
    expect(() => process.kill(leftovers[0], 0)).not.toThrow();
  });

  it.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)("isn't kept by a waiting run that gets %s", async (signal) => {
    const first = start();
    await first.says("locked");
    const second = start();
    await second.says("Waiting");
    const exited = new Promise((resolve) => second.run.once("exit", resolve));
    second.run.kill(signal);
    await exited;
    first.run.stdin.write("done\n");
    await first.says("released");
    const third = start();
    await third.says("locked");
    expect(second.printed()).not.toContain("locked");
  });
});
