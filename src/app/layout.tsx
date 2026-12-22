import type { Metadata, Viewport } from "next";
import { Fraunces, Inclusive_Sans } from "next/font/google";
import { Suspense } from "react";
import { WebAnalytics } from "@/components/web-analytics";
import "./globals.css";

const inclusive = Inclusive_Sans({ variable: "--font-inclusive", subsets: ["latin"] });
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  axes: ["SOFT", "WONK", "opsz"],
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
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inclusive.variable} ${fraunces.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <a href="#main" className="sr-only z-50 rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
          Skip to content
        </a>
        {process.env.NODE_ENV === "development" && process.env.LINECALL_LOCAL === "1" && (
          <div className="bg-accent py-1 text-center text-xs font-semibold text-background">
            Local development · Messages stay in the Outbox
          </div>
        )}
        <Suspense>{children}</Suspense>
        {process.env.VERCEL_ENV === "production" && <WebAnalytics />}
      </body>
    </html>
  );
}
