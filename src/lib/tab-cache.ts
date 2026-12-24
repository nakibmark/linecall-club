import "server-only";
import { cacheLife } from "next/cache";

/**
 * Call first in a team tab's page, right after `"use cache: private"`, so the
 * nav's links can prefetch the whole page and a tap shows it at once.
 *
 * "Private" keeps the result in the captain's own browser, never on the
 * server. What it shows can be up to a minute old, so opening the tab also
 * asks the server again and swaps in anything newer. That second look happens
 * because part of the response, the page title, isn't cached (`teamPageTitle`
 * reads the database): caching the title too would leave tabs a minute behind.
 *
 * React applies a field's `defaultValue` only once, so a form of saved values
 * would keep the older ones and undo a co-captain's change when saved. Use
 * the fields in saved-field.tsx for those, or don't cache the page (Settings).
 */
export function openFromPrefetch() {
  cacheLife({ stale: 60 });
}
