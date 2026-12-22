"use client";

import { useLinkStatus } from "next/link";

/**
 * Put inside a `<Link>`: it is there only while that link's page is loading,
 * so the link can style itself with `has-data-pending:` the moment it's tapped.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span data-pending hidden /> : null;
}
