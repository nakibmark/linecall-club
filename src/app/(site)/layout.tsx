import { SiteFrame } from "@/components/site-frame";

/** Pages outside a team that need a sign-in, or offer one. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return <SiteFrame>{children}</SiteFrame>;
}
