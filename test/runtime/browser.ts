import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ENGINES, type Size } from "./engines";
import { openGate } from "./gate";

/** Firefox unless told otherwise: `BROWSER=safari` or `BROWSER=chrome` runs the same checks there. */
export const BROWSER = (process.env.BROWSER || "firefox") as keyof typeof ENGINES;

/** Longer than the 300ms that Next.js waits after a save before it prefetches again. */
const QUIET_AFTER_SAVE = 500;
/** Otherwise links are prefetched as soon as the page sees them. */
const QUIET = 150;

/**
 * Just enough of a browser for what only one can show: what's on screen
 * between a tap and the server's answer, and how things move.
 */
export async function openBrowser() {
  const start = ENGINES[BROWSER];
  if (!start) throw new Error(`BROWSER can be ${Object.keys(ENGINES).join(", ")}, not ${BROWSER}.`);
  const engine = await start();

  return {
    /** A window of its own, signed in with this Cookie header. */
    async window(app: string, cookie: string, size: Size = { width: 1280, height: 900 }) {
      const gate = await openGate(app, cookie);
      const tab = await engine.tab(size);
      await tab.goto(gate.signIn);

      /** Runs in the page. Give it only what it needs as `arg`: it can't see this file. */
      async function run<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
        const json = await tab.evaluate(`(async () => JSON.stringify(await (${fn.toString()})(${JSON.stringify(arg) ?? "undefined"})))()`);
        return typeof json === "string" ? JSON.parse(json) : (undefined as R);
      }
      /** Waits until `fn` returns something truthy, and returns that. */
      async function until<A, R>(what: string, fn: (arg: A) => R, arg: A): Promise<R> {
        const end = Date.now() + 10_000;
        for (;;) {
          const value = await run(fn, arg).catch(() => undefined);
          if (value) return value;
          if (Date.now() > end) {
            const file = path.join(os.tmpdir(), `linecall-${BROWSER}-${Date.now()}.png`);
            await picture(file);
            throw new Error(`Waited 10 seconds for ${what}. It looked like ${file} and says: ${await text()}`);
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      const picture = async (file: string) => writeFileSync(file, Buffer.from(await tab.picture(), "base64"));
      const text = () =>
        run(() => [...document.querySelectorAll<HTMLElement>("#main > *")].filter((e) => e.checkVisibility()).map((e) => e.innerText).join("\n"), undefined);

      return {
        run,
        until,
        /** What the page (not the frame around it) shows. */
        text,
        /** Saves what's on screen as a PNG. */
        picture,
        async open(url: string) {
          // Firefox and Safari cancel a tab that's still loading when the window goes elsewhere, and
          // Next.js then goes to that tab after all. Leaving first gets that over with.
          await tab.goto(gate.signIn).catch(() => {});
          await tab.goto(gate.origin + url);
          await until(`${url} to load`, () => document.readyState === "complete" && !!document.querySelector("#main h1"), undefined);
        },
        /**
         * Opens a page in a frame that fills the window, for looking at it before it has loaded:
         * drivers wait for a page of its own to finish. What runs in the page finds it as `frames[0]`.
         */
        async openInFrame(url: string) {
          await tab.goto(gate.signIn);
          // Chrome is back from that before the page has a body to put the frame in.
          await until("a page to put the frame in", () => document.readyState === "complete", undefined);
          await run((url) => {
            const frame = document.createElement("iframe");
            frame.style.cssText = "position:fixed; inset:0; width:100%; height:100%; border:0";
            frame.src = url;
            document.body.append(frame);
          }, url);
        },
        /** Until every request has been answered for a moment, so prefetches are in. */
        async settle() {
          // Links are prefetched once React has taken over, which a busy machine can take a while to get to.
          await until("React to take over the links", () =>
            [...document.querySelectorAll("a[href]")].every((a) => !a.checkVisibility() || Object.keys(a).some((key) => key.startsWith("__react"))), undefined);
          const start = Date.now();
          for (;;) {
            const quiet = gate.quietSince();
            // Timed in the page, so one too busy to ask for anything yet isn't taken for a quiet one.
            const wait = Date.now() - gate.savedAt() < QUIET_AFTER_SAVE ? QUIET_AFTER_SAVE : QUIET;
            if (quiet !== undefined) await run((ms) => new Promise<void>((done) => setTimeout(done, ms)), wait);
            if (quiet !== undefined && quiet === gate.quietSince()) return;
            if (Date.now() - start > 20_000) throw new Error("Waited 20 seconds for requests to finish");
            await new Promise((r) => setTimeout(r, 25));
          }
        },
        /** Presses these keys, for what setting a field's value can't do. */
        async press(keys: string) {
          for (const key of keys) await tab.key(key);
        },
        hold: gate.hold,
        release: gate.release,
        releaseOldest: gate.releaseOldest,
        held: gate.held,
        posted: gate.posted,
        takePrefetched: gate.takePrefetched,
        async close() {
          await tab.close();
          await gate.close();
        },
      };
    },
    close: () => engine.close(),
  };
}

export type Window = Awaited<ReturnType<Awaited<ReturnType<typeof openBrowser>>["window"]>>;
