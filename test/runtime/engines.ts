import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { inject } from "vitest";
import { keep } from "./keeper";
import { observeSafari } from "./safari-process.mjs";
import { requireSafariDesktop } from "./safari-host";

/**
 * The three browsers people open the app with, each driven by what it comes
 * with, so there's nothing to add to package.json. They only do what a test
 * needs a browser for. What goes over the network is watched in gate.ts.
 */
export type Size = { width: number; height: number };
export type Tab = {
  goto(url: string): Promise<void>;
  /** Runs an expression that gives a string, or a promise of one. */
  evaluate(expression: string): Promise<unknown>;
  /** Presses and lets go of one key, in the field that has the keyboard. */
  key(key: string): Promise<void>;
  /** What's on screen, as a PNG in base64. */
  picture(): Promise<string>;
  close(): Promise<void>;
};
export type Engine = { tab(size: Size): Promise<Tab>; close(): Promise<void> };

type Json = Record<string, unknown>;

function installed(name: string, paths: (string | undefined)[]) {
  const found = paths.find((p) => p && existsSync(p));
  if (!found) throw new Error(`This check needs ${name}. Install it, or set ${name.toUpperCase()}_PATH.`);
  return found;
}

/** Starts a browser that prints the address it can be driven at, with a profile of its own. */
async function launch(name: string, command: string, args: (profile: string) => string[], prefs?: string) {
  const profile = mkdtempSync(path.join(inject("runDir"), "browser-"));
  if (prefs) writeFileSync(path.join(profile, "user.js"), prefs);
  const child = spawn(command, args(profile), { stdio: ["ignore", "ignore", "pipe"] });
  keep(inject("runDir"), child);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const address = await new Promise<string>((resolve, reject) => {
    let printed = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      printed += chunk;
      const found = printed.match(/ws:\/\/\S+/);
      if (found) resolve(found[0]);
    });
    child.once("error", reject);
    void exited.then(() => reject(new Error(`${name} exited early:\n${printed}`)));
  });
  return {
    address,
    async stop() {
      child.kill();
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Commands and answers over a WebSocket, matched by id. Firefox and Chrome both work this way. */
async function connect(address: string) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`Couldn't connect to ${address}`));
  });
  let lastId = 0;
  const waiting = new Map<number, (m: Json) => void>();
  socket.onmessage = (e) => {
    const m: Json = JSON.parse(String(e.data));
    // The browser picks the ids, so only call what is really there.
    const answer = typeof m.id === "number" ? waiting.get(m.id) : undefined;
    if (typeof answer === "function") answer(m);
  };
  return {
    call(method: string, params: Json = {}, sessionId?: string) {
      return new Promise<Json>((resolve, reject) => {
        const id = ++lastId;
        waiting.set(id, (m) => {
          waiting.delete(id);
          if (m.error) reject(new Error(`${method}: ${JSON.stringify(m.error)} ${m.message ?? ""}`));
          else resolve((m.result ?? {}) as Json);
        });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    close: () => socket.close(),
  };
}

/** Over WebDriver BiDi, the standard that Firefox has built in. */
async function firefox(): Promise<Engine> {
  const browser = await launch(
    "Firefox",
    installed("Firefox", [process.env.FIREFOX_PATH, "/Applications/Firefox.app/Contents/MacOS/firefox", "/usr/bin/firefox"]),
    (profile) => ["--headless", "--remote-debugging-port=0", "--no-remote", "--profile", profile],
    // Several windows are open at once, and none of them should slow down for being behind.
    // Firefox also keeps spare processes ready for sites nobody here will open.
    `user_pref("dom.min_background_timeout_value", 4);\nuser_pref("dom.timeout.enable_budget_timer_throttling", false);\nuser_pref("dom.ipc.processPrelaunch.enabled", false);\n`,
  );
  const { call, close } = await connect(`${browser.address}/session`);
  await call("session.new", { capabilities: {} });
  return {
    async tab({ width, height }) {
      const { context } = await call("browsingContext.create", { type: "window" });
      await call("browsingContext.setViewport", { context, viewport: { width, height }, devicePixelRatio: 1 });
      return {
        goto: async (url) => void (await call("browsingContext.navigate", { context, url, wait: "complete" })),
        async evaluate(expression) {
          const { result, exceptionDetails } = await call("script.evaluate", { expression, target: { context }, awaitPromise: true });
          if (exceptionDetails) throw new Error(`In the page: ${(exceptionDetails as { text: string }).text}`);
          return (result as { value?: unknown }).value;
        },
        async key(value) {
          // Keys only reach the window in front.
          await call("browsingContext.activate", { context });
          await call("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] }] });
        },
        picture: async () => String((await call("browsingContext.captureScreenshot", { context })).data),
        close: async () => void (await call("browsingContext.close", { context })),
      };
    },
    async close() {
      close();
      await browser.stop();
    },
  };
}

/** Over its DevTools protocol: it only speaks the standard one through a separate driver. */
async function chrome(): Promise<Engine> {
  const browser = await launch(
    "Chrome",
    installed("Chrome", [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"]),
    (profile) => [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
      "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
      // GitHub's runners don't let Chrome set up its sandbox. It only ever opens this app.
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "about:blank",
    ],
  );
  const { call, close } = await connect(browser.address);
  return {
    async tab({ width, height }) {
      const { targetId } = await call("Target.createTarget", { url: "about:blank", newWindow: true });
      const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
      const page = (method: string, params?: Json) => call(method, params, String(sessionId));
      await page("Page.enable");
      await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      return {
        async goto(url) {
          // The others leave a page with unsaved work without asking. Chrome would wait for an answer.
          await page("Runtime.evaluate", { expression: `addEventListener("beforeunload", (e) => e.stopImmediatePropagation(), true)` });
          await page("Page.navigate", { url });
        },
        async evaluate(expression) {
          const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (exceptionDetails) throw new Error(`In the page: ${JSON.stringify(exceptionDetails)}`);
          return (result as { value?: unknown }).value;
        },
        async key(key) {
          await page("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
          await page("Input.dispatchKeyEvent", { type: "keyUp", key });
        },
        picture: async () => String((await page("Page.captureScreenshot")).data),
        close: async () => void (await call("Target.closeTarget", { targetId })),
      };
    },
    async close() {
      close();
      await browser.stop();
    },
  };
}

/**
 * The real Safari, over the WebDriver that comes with macOS. Allow it once with
 * `sudo safaridriver --enable`, or Safari › Settings › Developer. Its windows
 * are on screen, and only one run at a time can have it.
 */
async function safari(): Promise<Engine> {
  requireSafariDesktop();
  if (process.platform !== "darwin") throw new Error("Safari only runs on a Mac.");
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "localhost", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const driver = spawn("safaridriver", ["-p", String(port)], { stdio: "ignore" });
  keep(inject("runDir"), driver);
  const exited = new Promise<void>((resolve) => driver.once("exit", () => resolve()));
  // One command at a time: each is for the window that was switched to last.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(work: () => Promise<T>) => {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  };
  async function call(method: string, url: string, body?: Json) {
    const res = await fetch(`http://localhost:${port}${url}`, { method, body: body && JSON.stringify(body) });
    const { value } = (await res.json()) as { value: Json | null };
    if (value?.error) throw new Error(`Safari: ${value.message || value.error}`);
    return value ?? {};
  }

  let id: unknown;
  const recordSafari = observeSafari(inject("runDir"));
  for (const end = Date.now() + 50_000; !id; ) {
    try {
      const created = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
      id = created.sessionId;
      recordSafari(created.capabilities);
    } catch (e) {
      // The driver isn't up yet, or another run has Safari.
      const wait = e instanceof Error && (e.message === "fetch failed" || e.message.includes("already paired"));
      if (!wait || Date.now() > end) {
        driver.kill();
        throw e;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const session = `/session/${id}`;
  // Stays open and empty, because a new window can only be asked for from another one.
  const base = String(await call("GET", `${session}/window`));
  return {
    tab: ({ width, height }) =>
      inTurn(async () => {
        await call("POST", `${session}/window`, { handle: base });
        const { handle } = await call("POST", `${session}/window/new`, { type: "window" });
        const here = <T,>(work: () => Promise<T>) =>
          inTurn(async () => {
            await call("POST", `${session}/window`, { handle });
            return work();
          });
        const evaluate = (expression: string) =>
          call("POST", `${session}/execute/async`, {
            script: `const done = arguments[0]; Promise.resolve(${expression}).then((value) => done({ value }), (e) => done({ failed: String(e) }))`,
            args: [],
          }).then((answer) => {
            if ("failed" in answer) throw new Error(`In the page: ${answer.failed}`);
            return answer.value;
          });
        await call("POST", `${session}/window`, { handle });
        // Its toolbar comes out of the height, so ask again for that much more.
        await call("POST", `${session}/window/rect`, { width, height });
        const inner = Number(await evaluate("innerHeight"));
        await call("POST", `${session}/window/rect`, { width, height: height + (height - inner) });
        return {
          goto: (url) => here(async () => void (await call("POST", `${session}/url`, { url }))),
          evaluate: (expression) => here(() => evaluate(expression)),
          key: (value) =>
            here(async () => void (await call("POST", `${session}/actions`, { actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] }] }))),
          picture: () => here(async () => String(await call("GET", `${session}/screenshot`))),
          close: () => here(async () => void (await call("DELETE", `${session}/window`))),
        } satisfies Tab;
      }),
    async close() {
      await inTurn(() => call("DELETE", session)).catch(() => {});
      driver.kill();
      await exited;
    },
  };
}

export const ENGINES = { firefox, safari, chrome };
