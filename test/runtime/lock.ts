import { spawn } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireSafariDesktop } from "./safari-host";

/**
 * One file for everything this person runs, whichever worktree it's in. Not in
 * a temporary folder: those differ between shells, and macOS empties them, after
 * which two runs could each lock a file of their own.
 */
const LOCK = path.join(os.userInfo().homedir, "Library/Application Support/linecall-club/browser-checks.lock");
const REMIND_MS = 60_000;
/** What lockf exits with when someone else has the lock (EX_TEMPFAIL). */
const TAKEN = 75;

/** Runs on GitHub's own machines have them to themselves. A Mac of ours that runs jobs for GitHub doesn't. */
export function needsLock(platform: string, env: Record<string, string | undefined>) {
  return platform === "darwin" && env.RUNNER_ENVIRONMENT !== "github-hosted";
}

/**
 * Has macOS's own lockf lock the open file `fd`. The lock belongs to the open
 * file, not to lockf, so this process has it until it closes the file or is gone.
 */
function lockf(fd: number, ...options: string[]) {
  return new Promise<boolean>((resolve, reject) => {
    const child = spawn("/usr/bin/lockf", ["-s", ...options, "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
    const stop = () => child.kill();
    process.once("exit", stop);
    child.once("error", (e) => {
      process.off("exit", stop);
      reject(e);
    });
    child.once("exit", (code, signal) => {
      process.off("exit", stop);
      if (code === 0) resolve(true);
      else if (code === TAKEN) resolve(false);
      else reject(new Error(`Couldn't lock the browser checks: lockf ended with ${signal ?? code}.`));
    });
  });
}

/** Waits until no other run has `file`, then keeps it until the returned function is called or this process ends. */
export async function takeLock(file: string, say: (message: string) => void = console.error) {
  mkdirSync(path.dirname(file), { recursive: true });
  // Node keeps this from the processes it starts, so a leftover browser can't hold the lock.
  // The file is never removed: a run waiting for the old one wouldn't see a new one's lock.
  const fd = openSync(file, "a+", 0o600);
  try {
    if (!(await lockf(fd, "-t", "0"))) {
      const status = () => say(`Waiting for other browser checks to finish: ${readFileSync(file, "utf8").trim() || "just started"}`);
      status();
      const reminder = setInterval(status, REMIND_MS);
      try {
        await lockf(fd);
      } finally {
        clearInterval(reminder);
      }
      say("The other browser checks are done. Starting.");
    }
    // Only for the message above. Whether it's locked is up to the system, so an old note does no harm.
    ftruncateSync(fd);
    writeSync(fd, `process ${process.pid} in ${process.cwd()}\n`);
  } catch (e) {
    closeSync(fd);
    throw e;
  }
  return () => closeSync(fd);
}

/** Vitest's global setup for the browser checks: one run at a time on a Mac, in any browser. */
export default async function setup() {
  if (process.env.BROWSER === "safari") requireSafariDesktop();
  if (needsLock(process.platform, process.env)) return takeLock(LOCK);
}
