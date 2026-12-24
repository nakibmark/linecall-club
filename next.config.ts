import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: ["@electric-sql/pglite"],
  // On Vercel this was 30 of the build's 50 seconds. CI's own Type check job has
  // to pass before anything is merged, so `next build` only checks elsewhere.
  typescript: { ignoreBuildErrors: !!process.env.CI },
  redirects: () => [
    // Old match links (in messages already sent) open the Lineup Builder.
    { source: "/teams/:teamId/matches/:matchId", destination: "/teams/:teamId/lineup/:matchId", permanent: false },
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
