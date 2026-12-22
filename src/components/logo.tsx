import Link from "next/link";

/** Brand mark: a plain ring (a ball seen from above, or a line call). */
export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="font-display flex shrink-0 items-center gap-2 whitespace-nowrap text-[1.1rem] font-semibold tracking-[-0.015em]">
      <span aria-hidden className="inline-block h-3.5 w-3.5 rounded-full border-[3px] border-accent" />
      Line Call Club
    </Link>
  );
}
