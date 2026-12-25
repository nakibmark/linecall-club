import { createServer, request } from "node:http";
import { connect, type AddressInfo } from "node:net";

type Prefetch = { path: string; url: string; headers: Record<string, string> };

/** Between two machines only, so not passed on, and not for a test to send again. */
const HOP = new Set(["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "accept-encoding"]);
const SIGN_IN = "/__sign-in";

let gates = 0;

/**
 * Stands between one browser window and the app: it signs the window in, and
 * can hold back its requests. Every browser can be watched this way, while
 * their own ways to do it differ and Safari has none. The window gets a host
 * name of its own, so its cookies and storage aren't shared with the others.
 */
export async function openGate(app: string, cookie: string) {
  // While holding, requests that open a page wait, or the ones that save something, or scripts. The rest go through.
  let holding: "open" | "action" | "script" | null = null;
  const held: (() => void)[] = [];
  let prefetched: Prefetch[] = [];
  // Requests the app hasn't finished answering, and when it last did.
  let waiting = 0;
  let answered = 0;
  let saved = 0;
  const posted: string[] = [];

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === SIGN_IN) {
      res.setHeader("set-cookie", cookie.split("; ").filter(Boolean).map((pair) => `${pair}; Path=/`));
      res.setHeader("content-type", "text/html");
      res.end("<!doctype html><title>Signed in</title>");
      return;
    }
    if (req.method === "POST") posted.push(url);
    const isAction = "next-action" in req.headers;
    const rsc = "rsc" in req.headers && !isAction;
    const opens = rsc && !("next-router-prefetch" in req.headers);
    if (rsc && !opens) {
      // Without the cookie, so a test can ask for the same thing as someone else.
      const headers = Object.entries(req.headers).flatMap(([name, value]) => (typeof value === "string" && name !== "cookie" && !HOP.has(name) ? [[name, value]] : []));
      prefetched.push({ path: url.split("?")[0], url: app + url, headers: Object.fromEntries(headers) });
    }
    const forward = () => {
      // The browser may have given up on one that was held back. There's nothing left to pass on
      // then, and on Node 24 the app can't stop while a connection to it stays silent.
      if (res.closed) return;
      waiting++;
      const passed = request(app + url, { method: req.method, headers: req.headers }, (answer) => {
        const headers = { ...answer.headers };
        // Safari keeps no Secure cookies here, and won't clear them either. In production everything is HTTPS.
        if (headers["set-cookie"]) headers["set-cookie"] = headers["set-cookie"].map((c) => c.replace(/; *secure/i, ""));
        res.writeHead(answer.statusCode ?? 502, headers);
        answer.pipe(res);
      });
      passed.on("error", () => res.destroy());
      res.on("close", () => {
        waiting--;
        answered = Date.now();
        if (req.method === "POST") saved = answered;
        passed.destroy();
      });
      req.pipe(passed);
    };
    if ((holding === "open" && opens) || (holding === "action" && isAction) || (holding === "script" && url.endsWith(".js"))) held.push(forward);
    else forward();
  });
  // The dev server's pages wait for their WebSocket before React starts.
  server.on("upgrade", (req, socket, head) => {
    const passed = connect(Number(new URL(app).port), "localhost", () => {
      const headers = req.rawHeaders.map((text, i) => (i % 2 ? `${text}\r\n` : `${text}: `)).join("");
      passed.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n`);
      passed.write(head);
      passed.pipe(socket).pipe(passed);
    });
    passed.on("error", () => socket.destroy());
    socket.on("error", () => passed.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://w${++gates}.localhost:${port}`;

  return {
    origin,
    signIn: origin + SIGN_IN,
    /** When the last request was answered, or nothing while one still isn't. Those held back don't count. */
    quietSince: () => (waiting ? undefined : answered),
    /** When the last save was answered. */
    savedAt: () => saved,
    hold(kind: "open" | "action" | "script" = "open") {
      holding = kind;
    },
    release() {
      holding = null;
      for (const forward of held.splice(0)) forward();
    },
    /** Lets only the request held longest through, and keeps holding. */
    releaseOldest() {
      held.shift()?.();
    },
    held: () => held.length,
    /** The address of everything posted so far, oldest first. */
    posted: () => [...posted],
    /** What was prefetched since the last call. */
    takePrefetched: () => prefetched.splice(0),
    async close() {
      held.length = 0;
      prefetched = [];
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
