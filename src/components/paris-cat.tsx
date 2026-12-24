import type { Court } from "@/lib/courts";

type Pose = "peek" | "sleep";

export function CatFace({ pose }: { pose: Pose | "court" }) {
  return (
    <>
      <path d="M-21-5L-20-25Q-20-27-18-26L-7-16Q0-18 7-16L18-26Q20-27 20-25L21-5C29 22-29 22-21-5Z" fill="#211d27" stroke={pose === "court" ? "none" : "#77677d"} strokeWidth="2" />
      <path d="M-17-20L-10-14L-17-10ZM17-20L10-14L17-10Z" fill="#e58c93" />
      <g strokeLinecap="round">
        {pose === "sleep" ? (
          <path d="M-14-1Q-9 5-4-1M4-1Q9 5 14-1" fill="none" stroke="#ffdfbc" strokeWidth="2.6" />
        ) : (
          <>
            <path d="M-9-1h.1M9-1h.1" stroke="#ffdc4a" strokeWidth="11" />
            <path d="M-9-4V2M9-4V2" stroke="#16131a" strokeWidth="4" />
            <path d="M-11-3h.1M7-3h.1" stroke="#fff" strokeWidth="2.5" />
          </>
        )}
        <path d="M-3 5H3L0 8Z" fill="#ff9e9f" />
        <path d="M-12 6L-30 3M-12 9L-29 13M12 6L30 3M12 9L29 13" stroke="#ffdfbc" strokeWidth="1.6" />
      </g>
    </>
  );
}

/** Away from the clay court, she hides in two quiet corners of the captain's pages. */
export function ParisCat({ court, pose }: { court: Court | null; pose: Pose }) {
  if (court !== "clay") return null;
  return (
    <svg aria-hidden="true" className="pointer-events-none ml-auto hidden shrink-0 dark:block print:hidden" width="56" height="36" viewBox="0 0 84 54">
      {pose === "peek" ? (
        <>
          <g transform="translate(42 31) rotate(9)">
            <CatFace pose="peek" />
          </g>
          <path d="M6 42H78V54H6Z" className="fill-background" />
          <g strokeLinecap="round">
            <path d="M5 42H79" stroke="#c66d46" strokeWidth="4" />
            <path d="M19 43h.1M65 43h.1" stroke="#77677d" strokeWidth="15" />
            <path d="M19 43h.1M65 43h.1" stroke="#211d27" strokeWidth="11" />
            <path d="M17 48v-3M21 48v-3M63 48v-3M67 48v-3" stroke="#77677d" strokeWidth="1.6" />
          </g>
        </>
      ) : (
        <>
          <ellipse cx="55" cy="28" rx="26" ry="22" fill="#211d27" stroke="#77677d" strokeWidth="2" />
          <g transform="translate(29 28) rotate(-14) scale(.88)">
            <CatFace pose="sleep" />
          </g>
          <path d="M74 25C74 47 42 51 26 44" fill="none" stroke="#514557" strokeWidth="10" strokeLinecap="round" />
          <circle cx="49" cy="43" r="9" fill="#d6de4a" />
          <path d="M41 39Q51 39 53 51M49 34Q50 41 58 42" fill="none" stroke="#fffce8" strokeWidth="1.8" />
        </>
      )}
    </svg>
  );
}
