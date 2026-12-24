"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

// Vercel groups dynamic routes, but the event URL can still contain credentials and IDs.
export function redactAnalyticsUrl(event: BeforeSendEvent) {
  const { origin, pathname } = new URL(event.url);
  const path = pathname
    .replace(/^\/r\/.+/, "/r/[token]")
    .replace(/^\/unsubscribe\/.+/, "/unsubscribe/[token]")
    .replace(/^\/auth\/(?!confirm$).+/, "/auth/[token]")
    .replace(/^\/demo\/.+/, "/demo/[code]")
    .replace(/^\/teams\/(?!new$)[^/]+/, "/teams/[teamId]")
    .replace(/\/(matches|lineup)\/[^/]+/, "/$1/[matchId]");
  return { ...event, url: origin + path };
}

export function WebAnalytics() {
  return <Analytics beforeSend={redactAnalyticsUrl} />;
}
