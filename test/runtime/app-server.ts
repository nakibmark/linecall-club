import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { inject } from "vitest";
import { localEnv } from "../../scripts/local-env";
import { keep } from "./keeper";

const next = createRequire(import.meta.url).resolve("next/dist/bin/next");

async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** `next start` (on the current build) or `next dev`, with every provider off and all its output kept. */
export async function startApp(mode: "start" | "dev", env: Record<string, string>) {
  if (mode === "start" && !existsSync(".next/BUILD_ID")) throw new Error("Run `npm run build` first: this runs the production server.");
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const output: string[] = [];
  // As in vitest.config.mts: don't spend CPU optimizing PGlite's WebAssembly. `next dev` passes
  // its flags on in NODE_OPTIONS, where Node doesn't allow this one.
  const flags = mode === "start" ? ["--liftoff-only"] : [];
  const child = spawn(process.execPath, [...flags, next, mode, "--port", String(port)], {
    // localEnv blanks every database, email and texting credential in the shell.
    env: {
      ...localEnv(process.env), LINECALL_LOCAL: "", AUTH_PROVIDER: "", APP_URL: url, ...env,
      NODE_ENV: mode === "dev" ? "development" : "production",
    },
  });
  keep(inject("runDir"), child);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        output.push(chunk);
        if (chunk.includes("Ready in")) resolve();
      });
    }
    void exited.then(() => reject(new Error(`next ${mode} exited early:\n${output.join("")}`)));
  });
  // Loading next.config.ts is only reported around the first request.
  await fetch(`${url}/_next/static/none`);
  const banner = output.splice(0).join("");

  return {
    url,
    banner,
    /** Everything the server has printed since it was ready. */
    log: () => output.join(""),
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}
