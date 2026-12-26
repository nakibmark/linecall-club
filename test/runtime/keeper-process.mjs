// Cleans up after a run of the browser checks, however the run ended.
//
// Every test file starts a browser and a server. When the run is killed (an
// agent's time limit, Ctrl-C, a crash), no `afterAll` gets to stop them, and
// they would keep gigabytes of memory until someone noticed. keeper.ts starts
// this with a pipe to the run, and the system closes that pipe when the run is
// gone, even after `kill -9`.
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { stopSafari } from "./safari-process.mjs";

const dir = process.argv[2];

// Whatever stops the run may be sent to this too. It has to outlive the run.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});

/** What is still running. Each is a file named after its process id, which goes away when the process does. */
function running() {
  return readdirSync(path.join(dir, "running")).map(Number).filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

function stopAll(signal) {
  for (const pid of running()) {
    try {
      process.kill(pid, signal);
    } catch {
      // It stopped in the meantime.
    }
  }
}

process.stdin.resume().on("close", async () => {
  stopAll("SIGTERM");
  for (const end = Date.now() + 5000; running().length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  stopAll("SIGKILL");
  try {
    await stopSafari(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
