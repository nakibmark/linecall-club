import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** @returns {string} */
function processes() {
  const result = spawnSync("/bin/ps", ["-ww", "-U", String(process.getuid()), "-o", "pid=,lstart=,command="],
    { encoding: "utf8", env: { LC_ALL: "C" }, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("Could not check Safari process ownership.");
  return result.stdout;
}

// macOS launches Safari independently of safaridriver. The driver may also
// reuse an existing app, even one left over from an earlier automation run.
const app = /^ *\d+\s+.{24}\s+\/[^\n]*?\/Safari\.app\/Contents\/MacOS\/Safari(?: |$)/m;
const automation = /^\d+\s+.{24}\s+\/(?:System\/Volumes\/Preboot\/Cryptexes\/App\/System\/)?Applications\/Safari\.app\/Contents\/MacOS\/Safari (?:-ApplePersistenceIgnoreStateQuietly YES )?--automation$/;

export function observeSafari(dir, list = processes) {
  const file = path.join(dir, "safari");
  if (existsSync(file) || app.test(list())) return () => {};
  return (capabilities) => {
    const pid = capabilities?.["safari:processID"];
    if (!Number.isSafeInteger(pid) || pid <= 1) return;
    const line = list().split("\n").map(s => s.trim()).find(s => s.startsWith(pid + " "));
    if (line && automation.test(line)) writeFileSync(file, line);
  };
}

// Once for the suite, after the last driver exits, including interrupted runs.
// Match the original start time and command too, in case the PID was reused.
export async function stopSafari(dir, list = processes, signal = process.kill) {
  const file = path.join(dir, "safari");
  if (!existsSync(file)) return;
  const original = readFileSync(file, "utf8");
  const pid = Number.parseInt(original, 10);
  if (!automation.test(original) || pid <= 1) return;
  const sameApp = output => output.split("\n").some(line => line.trim() === original);
  const current = list();
  if (!sameApp(current) || /^ *\d+\s+.{24}\s+(?:\/\S*\/)?safaridriver(?: |$)/m.test(current)) return;
  try {
    signal(pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return;
  }
  for (let i = 0; i < 20; i++) {
    await delay(100);
    if (!sameApp(list())) return;
  }
  console.error(`Safari automation process ${pid} did not exit after SIGTERM.`);
}
