import { expect, it } from "vitest";
import { redactAnalyticsUrl } from "@/components/web-analytics";

it.each([
  ["/?expired=1#access_token=secret", "/"],
  ["/auth/confirm?token_hash=secret&type=email", "/auth/confirm"],
  ["/auth/secret", "/auth/[token]"],
  ["/r/secret?match=m1&answer=yes", "/r/[token]"],
  ["/unsubscribe/secret", "/unsubscribe/[token]"],
  ["/demo/secret", "/demo/[code]"],
  ["/teams/new", "/teams/new"],
  ["/teams/t1/roster?q=player", "/teams/[teamId]/roster"],
  ["/teams/t1/lineup/m1", "/teams/[teamId]/lineup/[matchId]"],
  ["/teams/t1/matches/m1", "/teams/[teamId]/matches/[matchId]"],
])("redacts private values in analytics for %s", (path, expected) => {
  const origin = "https://linecall.club";
  expect(redactAnalyticsUrl({ type: "pageview", url: origin + path })).toEqual({
    type: "pageview",
    url: origin + expected,
  });
});
