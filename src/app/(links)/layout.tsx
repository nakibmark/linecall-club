import { SiteFrame } from "@/components/site-frame";

/**
 * Pages opened with a link someone was sent: a player's answers, stopping
 * email, the demo and finishing sign-in. Nobody has to be signed in, so they
 * never use a captain's refresh token (see src/proxy.ts), and neither may
 * anything they load by themselves. Links from here to a captain's page
 * therefore can't be prefetched.
 */
export default function LinksLayout({ children }: LayoutProps<"/">) {
  return <SiteFrame prefetch={false}>{children}</SiteFrame>;
}
