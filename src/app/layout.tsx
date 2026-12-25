import type { Metadata, Viewport } from "next";
import { Public_Sans } from "next/font/google";
import localFont from "next/font/local";
import { Suspense } from "react";
import { WebAnalytics } from "@/components/web-analytics";
import "./globals.css";

const publicSans = Public_Sans({ variable: "--font-public-sans", subsets: ["latin"] });
// Google Fonts' own Fraunces files with what we never vary left out: SOFT is
// always 45, WONK always 1 and the weight 500 to 600. That's less than half the
// download for the same shapes. See fonts/README.md. globals.css has the stand-in
// to show until it's here.
const fraunces = localFont({
  variable: "--font-fraunces",
  src: "./fonts/fraunces-latin.woff2",
  weight: "500 600",
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});
// Only downloaded for a name that needs them.
const frauncesLatinExt = localFont({
  variable: "--font-fraunces-latin-ext",
  src: "./fonts/fraunces-latin-ext.woff2",
  weight: "500 600",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});
const frauncesVietnamese = localFont({
  variable: "--font-fraunces-vietnamese",
  src: "./fonts/fraunces-vietnamese.woff2",
  weight: "500 600",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB" }],
});

export const metadata: Metadata = {
  title: "Line Call Club",
  description: "Tennis team scheduling, availability, lineups and team communications.",
  manifest: "/manifest.webmanifest",
  // Keep private links out of same-origin analytics request headers.
  referrer: "strict-origin",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#121212" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${publicSans.variable} ${fraunces.variable} ${frauncesLatinExt.variable} ${frauncesVietnamese.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        {/*
         * Safari holds back a new page's first frame, and requestAnimationFrame with it, until
         * the page has enough on it or has loaded to the last script and font. The outline we
         * send first is too bare to count. A picture over 32 by 32 does, and nobody sees this one.
         */}
        <svg aria-hidden width={33} height={33} className="pointer-events-none absolute" />
        {/*
         * React keeps a page back until 300ms after its outline, even when it's already here.
         * It counts from the time it puts in $RT, so don't let it keep one. That's a variable of
         * React's own: test/runtime/first-paint.runtime.ts fails if a new version stops using it.
         */}
        <script dangerouslySetInnerHTML={{ __html: `Object.defineProperty(window,"$RT",{set(){}})` }} />
        <a href="#main" className="sr-only z-50 rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:top-[max(0.5rem,env(safe-area-inset-top))] focus:left-[max(0.5rem,env(safe-area-inset-left))]">
          Skip to content
        </a>
        {process.env.NODE_ENV === "development" && process.env.LINECALL_LOCAL === "1" && (
          <div className="bg-accent py-1 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] text-center text-xs font-semibold text-background">
            Local development · Messages stay in the Outbox
          </div>
        )}
        <Suspense>{children}</Suspense>
        {process.env.VERCEL_ENV === "production" && <WebAnalytics />}
      </body>
    </html>
  );
}
