import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observeSafari, stopSafari } from "./runtime/safari-process.mjs";

const app = "  63547 Fri Dec 25 19:13:39 2026  /System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari";
const automated = app + " -ApplePersistenceIgnoreStateQuietly YES --automation";
const driver = "  63544 Fri Dec 25 19:13:39 2026  /usr/bin/safaridriver -p 9638";
const capabilities = { "safari:processID": 63547 };

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "safari-test-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("stops the Safari instance the driver launched once at the end of a multi-file suite", async () => {
  let output = driver;
  const list = () => output;
  const record = observeSafari(dir, list);
  output += "\n" + automated;
  record(capabilities);
  observeSafari(dir, list)(capabilities);
  output = automated;
  const signal = vi.fn(() => { output = ""; return true as const; });
  await stopSafari(dir, list, signal);
  expect(signal).toHaveBeenCalledExactlyOnceWith(63547, "SIGTERM");
});

it.each([
  ["already open", app, automated, capabilities, automated],
  ["earlier automation", automated, automated, capabilities, automated],
  ["ordinary launch", "", app, capabilities, app],
  ["unknown owner", "", automated, {}, automated],
  ["different PID", "", automated, { "safari:processID": 123 }, automated],
  ["reused PID", "", automated, capabilities, automated.replace("19:13", "19:15")],
  ["other driver", "", automated, capabilities, automated + "\n" + driver],
  ["driver without a path", "", automated, capabilities, automated + "\n" + driver.replace("/usr/bin/", "")],
  ["already gone", "", automated, capabilities, ""],
] as const)("leaves Safari alone when %s", async (_, before, during, caps, after) => {
  let output: string = before;
  const record = observeSafari(dir, () => output);
  output = during;
  record(caps);
  const signal = vi.fn();
  await stopSafari(dir, () => after, signal);
  expect(signal).not.toHaveBeenCalled();
});
