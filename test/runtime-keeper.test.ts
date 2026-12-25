import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const KEEPER = path.join(import.meta.dirname, "runtime/keeper.ts");

/** A stand-in for a test run: it starts the keeper and one long-running process, then says where they are. */
const RUN = `
  import { spawn } from "node:child_process";
  import { mkdtempSync } from "node:fs";
  import { keep, startKeeper } from ${JSON.stringify(KEEPER)};
  const { dir, finish } = startKeeper();
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  keep(dir, child);
  mkdtempSync(dir + "/browser-");
  process.stdin.once("data", async () => {
    await finish();
    process.exit();
  });
  console.log(JSON.stringify({ dir, pid: child.pid }));
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let started: { dir: string; pid: number } | undefined;
afterEach(() => {
  if (started && alive(started.pid)) process.kill(started.pid, "SIGKILL");
  started = undefined;
});

async function startRun() {
  const run = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", RUN], { stdio: ["pipe", "pipe", "inherit"] });
  const line = await new Promise<string>((resolve) => run.stdout.setEncoding("utf8").once("data", resolve));
  started = JSON.parse(line) as { dir: string; pid: number };
  expect(alive(started.pid)).toBe(true);
  return { run, ...started };
}

it.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)("stops what a run started, and removes its files, after the run gets %s", async (signal) => {
  const { run, dir, pid } = await startRun();
  run.kill(signal);
  await vi.waitFor(() => {
    expect(alive(pid)).toBe(false);
    expect(existsSync(dir)).toBe(false);
  }, 10_000);
});

it("has cleaned up by the time a run that ends normally is over", async () => {
  const { run, dir, pid } = await startRun();
  const exited = new Promise((resolve) => run.once("exit", resolve));
  run.stdin.write("done\n");
  await exited;
  expect(alive(pid)).toBe(false);
  expect(existsSync(dir)).toBe(false);
});
