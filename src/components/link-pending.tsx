"use client";

import { useLinkStatus } from "next/link";
import { createPortal } from "react-dom";

/**
 * Put inside a `<Link>`: it is there only while that link's page is loading,
 * so the link can style itself with `has-data-pending:` the moment it's tapped.
 * A load that takes a while also gets a bar along the top of the screen.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <>
      <span data-pending hidden />
      {/* In the themed frame, not the link: the blurred phone header would trap a fixed child. */}
      {createPortal(
        <div role="status" aria-label="Loading" className="loading-bar" />,
        document.querySelector("[data-theme]") ?? document.body,
      )}
    </>
  );
}
