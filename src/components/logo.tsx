import Link from "next/link";

/**
 * The wordmark with the Banked L in one ink. This is the drawing for small
 * sizes, with the stripes further apart and no seams on the ball. The rest are
 * in docs/brand/banked-l.
 */
export function Logo({ href = "/", prefetch }: { href?: string; prefetch?: false }) {
  return (
    <Link href={href} prefetch={prefetch} className="font-display flex shrink-0 items-center gap-2 whitespace-nowrap text-[1.1rem] font-semibold tracking-[-0.015em]">
      <svg aria-hidden viewBox="0 0 16 16" className="size-5 shrink-0 fill-accent">
        <path d="M3 1H5.2L3.3 8.45Q2.22 13 6.35 13H15L14.45 15H6Q-.55 15 1.1 8.1Z" />
        <path d="M6.6 1H8.8L6.88 8.05Q6.55 9.4 7.65 9.4H15.9L15.35 11.55H7Q3.6 11.55 4.6 8.2Z" />
        <circle cx={12.2} cy={4.5} r={3.15} />
      </svg>
      Line Call Club
    </Link>
  );
}
