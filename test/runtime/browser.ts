import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Just enough of a browser for what only one can show: what's on screen
 * between a tap and the server's answer. It drives the installed Chrome over
 * its DevTools protocol, so there's nothing to add to package.json. Set
 * CHROME_PATH if yours is somewhere else.
 */
const CHROME = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((p) => p && existsSync(p));

type Json = Record<string, unknown>;
type Prefetch = { path: string; url: string; headers: Record<string, string> };
type Message = { id?: number; method?: string; params?: Json; result?: Json; error?: { message: string }; sessionId?: string };

export async function openBrowser() {
  if (!CHROME) throw new Error("This check needs Google Chrome. Install it, or set CHROME_PATH.");
  const profile = mkdtempSync(path.join(os.tmpdir(), "linecall-chrome-"));
  const chrome = spawn(
    CHROME,
    // GitHub's runners don't let Chrome set up its sandbox. It only ever opens this app.
    [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
      // Several windows are open at once, and Chrome slows down the ones behind.
      "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = new Promise<void>((resolve) => chrome.once("exit", () => resolve()));
  const address = await new Promise<string>((resolve, reject) => {
    let printed = "";
    chrome.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      printed += chunk;
      const found = printed.match(/ws:\/\/\S+/);
      if (found) resolve(found[0]);
    });
    void exited.then(() => reject(new Error(`Chrome exited early:\n${printed}`)));
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  let lastId = 0;
  const waiting = new Map<number, (m: Message) => void>();
  const listeners = new Map<string, (method: string, params: Json) => void>();
  socket.onmessage = (e) => {
    const m: Message = JSON.parse(String(e.data));
    // Chrome picks the ids, so only call what is really there.
    if (m.id) {
      const answer = waiting.get(m.id);
      if (typeof answer === "function") answer(m);
    } else if (m.sessionId && m.method) {
      const listener = listeners.get(m.sessionId);
      if (typeof listener === "function") listener(m.method, m.params ?? {});
    }
  };
  function send(method: string, params: Json = {}, sessionId?: string) {
    return new Promise<Json>((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, (m) => {
        waiting.delete(id);
        if (m.error) reject(new Error(`${method}: ${m.error.message}`));
        else resolve(m.result ?? {});
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  return {
    /** A window of its own, signed in with this Cookie header. */
    async window(origin: string, cookie: string, { width = 1280, height = 900 } = {}) {
      const { browserContextId } = await send("Target.createBrowserContext");
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const page = (method: string, params?: Json) => send(method, params, String(sessionId));

      // While holding, requests that open a page wait, or the ones that save something. The rest go through.
      let holding: "open" | "action" | null = null;
      let held: string[] = [];
      let opened = 0;
      let prefetched: Prefetch[] = [];
      listeners.set(String(sessionId), (method, params) => {
        if (method !== "Fetch.requestPaused") return;
        const { url, headers } = params.request as { url: string; headers: Record<string, string> };
        const sent = new Set(Object.keys(headers).map((h) => h.toLowerCase()));
        const requestId = String(params.requestId);
        const isAction = sent.has("next-action");
        const opens = sent.has("rsc") && !sent.has("next-router-prefetch") && !isAction;
        if (opens) opened++;
        else if (sent.has("rsc")) {
          // Without the cookie, so a test can ask for the same thing as someone else.
          prefetched.push({ path: new URL(url).pathname, url, headers: Object.fromEntries(Object.entries(headers).filter(([h]) => h.toLowerCase() !== "cookie")) });
        }
        if ((holding === "open" && opens) || (holding === "action" && isAction)) held.push(requestId);
        else void page("Fetch.continueRequest", { requestId }).catch(() => {});
      });
      await page("Page.enable");
      await page("Fetch.enable", { patterns: [{ urlPattern: `${origin}/*` }] });
      await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      for (const pair of cookie.split("; ").filter(Boolean)) {
        const at = pair.indexOf("=");
        await page("Network.setCookie", { name: pair.slice(0, at), value: pair.slice(at + 1), url: origin });
      }

      /** Runs in the page. Give it only what it needs as `arg`: it can't see this file. */
      async function run<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
        const { result, exceptionDetails } = await page("Runtime.evaluate", {
          expression: `(${fn.toString()})(${JSON.stringify(arg) ?? "undefined"})`, awaitPromise: true, returnByValue: true,
        });
        if (exceptionDetails) throw new Error(`In the page: ${JSON.stringify(exceptionDetails)}`);
        return (result as { value: R }).value;
      }
      /** Waits until `fn` returns something truthy, and returns that. */
      async function until<A, R>(what: string, fn: (arg: A) => R, arg: A): Promise<R> {
        const end = Date.now() + 10_000;
        for (;;) {
          const value = await run(fn, arg).catch(() => undefined);
          if (value) return value;
          if (Date.now() > end) throw new Error(`Waited 10 seconds for ${what}. The page says: ${await text()}`);
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      const text = () =>
        run(() => [...document.querySelectorAll<HTMLElement>("#main > *")].filter((e) => e.checkVisibility()).map((e) => e.innerText).join("\n"), undefined);

      return {
        run,
        until,
        /** What the page (not the frame around it) shows. */
        text,
        /** Presses these keys, for what setting a field's value can't do. */
        async press(keys: string) {
          for (const key of keys) {
            await page("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
            await page("Input.dispatchKeyEvent", { type: "keyUp", key });
          }
        },
        async open(url: string) {
          await page("Page.navigate", { url: origin + url });
          await until(`${url} to load`, () => document.readyState === "complete" && !!document.querySelector("#main h1"), undefined);
        },
        /** Until every request has been answered for a moment, so prefetches are in. */
        async settle() {
          for (let before = -1; before !== opened + prefetched.length; ) {
            before = opened + prefetched.length;
            await new Promise((r) => setTimeout(r, 700));
          }
        },
        hold(kind: "open" | "action" = "open") {
          holding = kind;
        },
        async release() {
          holding = null;
          for (const requestId of held.splice(0)) await page("Fetch.continueRequest", { requestId }).catch(() => {});
        },
        /** Lets only the request held longest through, and keeps holding. */
        async releaseOldest() {
          const requestId = held.shift();
          if (requestId) await page("Fetch.continueRequest", { requestId });
        },
        held: () => held.length,
        /** What was prefetched since the last call. */
        takePrefetched: () => prefetched.splice(0),
        async close() {
          held = [];
          prefetched = [];
          listeners.delete(String(sessionId));
          await send("Target.disposeBrowserContext", { browserContextId });
        },
      };
    },
    async close() {
      socket.close();
      chrome.kill();
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

export type Window = Awaited<ReturnType<Awaited<ReturnType<typeof openBrowser>>["window"]>>;
