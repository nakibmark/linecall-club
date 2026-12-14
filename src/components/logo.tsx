import Link from "next/link";

/** Brand mark: a plain ring (a ball seen from above, or a line call). */
export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[1.05rem] font-bold tracking-tight">
      <span aria-hidden className="inline-block h-3.5 w-3.5 rounded-full border-[3px] border-current" />
      Line Call Club
    </Link>
  );
}
