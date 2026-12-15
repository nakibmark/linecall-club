import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Home from "@/app/(site)/page";

vi.mock("next/cache", () => ({ io: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => null }));
vi.mock("@/app/actions", () => ({ loginAction: vi.fn() }));

it("allows keyboard text replacements and validates the expanded email with a trailing space", async () => {
  const stream = await renderToReadableStream(createElement(Home, {
    params: Promise.resolve({}),
    searchParams: Promise.resolve({}),
  }));
  await stream.allReady;
  const html = await new Response(stream).text();
  const field = html.match(/<input\b[^>]*name="email"[^>]*>/i)?.[0] ?? "";
  expect(field).toContain('type="text"');
  expect(field).toMatch(/inputmode="email"/i);
  expect(field).toMatch(/autocorrect="on"/i);
  expect(field).toContain("required");
  const pattern = new RegExp(field.match(/pattern="([^"]+)"/)?.[1] ?? "", "v");
  expect("captain@example.com ").toMatch(pattern);
  expect("@@").not.toMatch(pattern);
  expect("captain @example.com").not.toMatch(pattern);
});
