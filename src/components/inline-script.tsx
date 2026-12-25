"use client";

/**
 * A script that runs as the browser reads the page, before React and the rest
 * of our scripts are here. React never runs one it adds to a page itself, and
 * warns about it, so there it's only text (the Next.js guide "How to prevent
 * flash before hydration" explains this).
 */
export function InlineScript({ html }: { html: string }) {
  return <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: html }} />;
}
