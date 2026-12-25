import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openBrowser } from "./browser";
import { CAPTAIN_NAME, serveSeason, TEAM_NAME } from "./season";

/**
 * A refresh token works once, and a browser that presents an old copy of one
 * ends the captain's session everywhere. So only pages that need a sign-in may
 * present it, and only from the proxy, which can save the new one.
 */

// How a browser asks for a page: opening it, following a link to it, and prefetching that link.
const REQUESTS: [string, Record<string, string>][] = [
  ["page load", {}],
  ["navigation", { rsc: "1" }],
  ["app shell prefetch", { rsc: "1", "next-router-prefetch": "3" }],
  ["full prefetch", { rsc: "1", "next-router-prefetch": "2" }],
];

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
/** Everything a private link opens. Nobody needs to sign in for these. */
let linked: string[];
beforeAll(async () => {
  browser = await openBrowser();
  season = await serveSeason("start", { theme: "clay" });
  linked = [...season.pages.open.slice(1), ...Object.values(season.links)];
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});
afterEach(() => expect(season.app.log()).toBe(""));

/** Asks for a page as a browser holding this cookie does. */
async function ask(page: string, cookie: string, headers: Record<string, string>) {
  // Next.js redirects a request for a link's data to an address with its headers' hash in it, which browsers add themselves.
  const { url } = await fetch(season.app.url + page, { headers });
  const res = await fetch(url, { headers: { ...headers, cookie }, redirect: "manual" });
  return { status: res.status, body: await res.text(), cookies: res.headers.getSetCookie() };
}

/** How many times the session was refreshed meanwhile. */
async function refreshes(during: () => Promise<unknown>) {
  const before = season.supabase.refreshes();
  await during();
  return season.supabase.refreshes() - before;
}

describe.each(REQUESTS)("%s", (kind, headers) => {
  const complete = kind === "page load" || kind === "navigation";

  it("leaves an expired session alone on every page a link opens", async () => {
    const { supabase, files } = season;
    for (const page of [...linked, files.manifest]) {
      const spent = await refreshes(async () => {
        const { status, body, cookies } = await ask(page, supabase.expired(), headers);
        expect(status, page).toBe(200);
        expect(cookies, page).toEqual([]);
        expect(body, page).not.toContain(CAPTAIN_NAME);
      });
      expect(spent, page).toBe(0);
    }
  });

  it("uses what's left of a session there without refreshing it", async () => {
    const { supabase } = season;
    for (const cookie of [supabase.signedIn(), supabase.expiring()]) {
      for (const page of linked) {
        const spent = await refreshes(async () => {
          const { body, cookies } = await ask(page, cookie, headers);
          expect(cookies, page).toEqual([]);
          if (!complete) return;
          expect(body, page).toContain(CAPTAIN_NAME);
          expect(body, page).toMatch(/data-theme"?[=:]"clay"/);
        });
        expect(spent, page).toBe(0);
      }
    }
  });

  it("refreshes an expired session once on a captain's page and saves it", async () => {
    const { pages, supabase } = season;
    for (const page of [...pages.team, ...pages.account]) {
      const spent = await refreshes(async () => {
        const { status, body, cookies } = await ask(page, supabase.expired(), headers);
        expect(status, page).toBe(200);
        if (complete) expect(body, page).toContain(pages.team.includes(page) ? TEAM_NAME : CAPTAIN_NAME);
        expect(savedUntil(cookies), page).toBeGreaterThan(Date.now());
      });
      expect(spent, page).toBe(1);
    }
  });
});

it("refreshes an expired session once for a captain's downloads and saves", async () => {
  const { app, files, pages, supabase } = season;
  for (const [url, method, status] of [[files.roster, "GET", 200], [`${pages.team[0]}/opened`, "POST", 204]] as const) {
    const spent = await refreshes(async () => {
      const res = await fetch(app.url + url, { method, headers: { cookie: supabase.expired() } });
      expect(res.status, url).toBe(status);
      expect(savedUntil(res.headers.getSetCookie()), url).toBeGreaterThan(Date.now());
    });
    expect(spent, url).toBe(1);
  }
});

// Links on a page are requested ahead of time, and "/" and "/teams" are captain pages.
it("doesn't refresh behind an open player page, and signs the captain back in when they leave it", async () => {
  const captain = await browser.window(season.app.url, season.supabase.expired(), { width: 390, height: 844 });
  try {
    for (const page of ["/demo/wrong-code", "/no-such-page", ...linked]) {
      const spent = await refreshes(async () => {
        await captain.openInFrame(page);
        await captain.until(`React to take over ${page}`, () => {
          const links = [...frames[0].document.querySelectorAll("a[href='/'], a[href='/teams']")];
          return !!frames[0].document.querySelector("main") && links.length > 0 && links.every((a) => Object.keys(a).some((key) => key.startsWith("__react")));
        }, undefined);
        await captain.settle();
      });
      const prefetched = captain.takePrefetched().map((p) => p.path);
      expect(prefetched, page).not.toContain("/");
      expect(prefetched, page).not.toContain("/teams");
      expect(spent, page).toBe(0);
    }

    const spent = await refreshes(async () => {
      await captain.run(() => frames[0].document.querySelector<HTMLElement>("header a[href='/']")!.click(), undefined);
      await captain.until("the captain's teams, with their account menu and theme", (name) => {
        const page = frames[0].document;
        return frames[0].location.pathname === "/teams" && !!page.querySelector("[data-theme=clay] header")?.textContent?.includes(name);
      }, CAPTAIN_NAME);
    });
    expect(spent).toBe(1);
  } finally {
    await captain.close();
  }
});

it("saves and signs out from pages left open until the session expired", async () => {
  const { app, pages, supabase } = season;
  const captain = await browser.window(app.url, supabase.signedIn());
  const expire = () => captain.run((cookie) => void (document.cookie = `${cookie}; path=/`), supabase.expired());
  const tap = (what: string, selector: string) =>
    captain.until(what, (selector) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el || !Object.keys(el).some((key) => key.startsWith("__react"))) return false;
      el.click();
      return true;
    }, selector);
  try {
    await captain.open("/preferences");
    await captain.settle();
    await expire();
    expect(await refreshes(async () => {
      await tap("the Grass theme", "button[value=grass]");
      await captain.until("the theme to change", () => !!document.querySelector("[data-theme=grass] header"), undefined);
    })).toBe(1);

    await captain.open(pages.open[1]);
    await captain.settle();
    await expire();
    const logoutsBefore = supabase.logouts();
    expect(await refreshes(async () => {
      await tap("the account menu", "header summary");
      await tap("Sign out", "header form button");
      await captain.until("the sign-in page", () => location.pathname === "/" && !!document.querySelector("#email"), undefined);
    })).toBe(0);
    expect(supabase.logouts()).toBe(logoutsBefore);
    expect(await captain.run(() => document.cookie, undefined)).not.toContain("auth-token");

    await expire();
    const demoLogoutsBefore = supabase.logouts();
    expect(await refreshes(async () => {
      await captain.open("/demo/local-season");
      await captain.settle();
      await tap("Start the demo", "main form button");
      await captain.until("the demo team", () => location.pathname.startsWith("/teams/"), undefined);
    })).toBe(0);
    expect(supabase.logouts()).toBe(demoLogoutsBefore);
    expect(await captain.run(() => document.cookie, undefined)).not.toContain("auth-token");
  } finally {
    await captain.close();
  }
});

/** When the session in these Set-Cookie headers expires, or nothing if there's none. */
function savedUntil(cookies: string[]) {
  const value = cookies.map((c) => c.match(/^sb-localhost-auth-token=base64-([^;]+)/)?.[1]).find(Boolean);
  return value && JSON.parse(Buffer.from(value, "base64url").toString()).expires_at * 1000;
}
