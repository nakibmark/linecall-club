import { useId } from "react";
import { Lamp } from "./court-night";

export type CourtView = { small: boolean; phone: boolean };

// Local coordinates run up the edge of the court from the bottom of the picture.
// The shallower slice on a phone fits below the actions. On cards it leaves the
// middle clear for all three line calls, including the ball's width.
function edge({ small, phone }: CourtView, wide: string) {
  if (phone) return "translate(139 136) rotate(48) scale(.53)";
  if (small) return "translate(177 136) rotate(30) scale(.5)";
  return wide;
}

/** London. The clipped border between the striped lawn and a brick garden walk. */
export function Garden(view: CourtView) {
  const bloom = useId();
  const leaves = useId();
  const heads = [
    [16, -320, 0.92], [28, -280, 0.78], [13, -244, 1], [37, -209, 0.8], [12, -180, 0.68],
    [33, -148, 1], [8, -120, 0.75], [31, -82, 0.92], [9, -49, 0.7], [29, -10, 1.05],
  ];
  return (
    <g transform={edge(view, "translate(492 316) rotate(62)")}>
      <defs>
        <g id={leaves}>
          <path fill="#21683d" d="M0 0Q-26 2-32-23Q-4-27 0 0M0 0Q-18-22 8-37Q20-15 0 0M0 0Q15-22 32-7Q27 14 0 0" />
          <path fill="#478b49" d="M0 0Q-26 2-32-23M0 0Q-18-22 8-37M0 0Q15-22 32-7" />
        </g>
        <g id={bloom}>
          <path fill="currentColor" d="M-20 4Q-24-7-15-12Q-11-22 0-19Q12-23 17-11Q26-3 19 7Q15 21 3 19Q-8 24-14 14Q-23 13-20 4" />
          <path opacity=".16" d="M-20 4Q-3 19 19-6Q26-3 19 7Q15 21 3 19Q-8 24-14 14Q-23 13-20 4" />
          {[[0, 0], [-10, -7], [3, -12], [13, -5], [9, 7], [-4, 12], [-13, 5]].map(([x, y], i) => (
            <path key={i} transform={`translate(${x} ${y}) rotate(${i * 32})`} fill="#fff" opacity={i % 2 ? 0.55 : 0.32}
              d="M0-1C-7-3-6-8 0-7Q6-7 1-1Q8-5 7 1Q6 6 1 1Q5 8-1 7Q-7 6-1 1Q-8 5-7-1Q-6-6 0-1" />
          ))}
        </g>
      </defs>
      <path fill="#ad6752" className="dark:fill-[#593942]" d="M40-380H320V0H40Z" />
      <path stroke="#eab18c" className="dark:stroke-[#a36c62]" strokeWidth="2" opacity=".65" d="M90-340V0M126-340V0M162-340V0M54-276H90M90-236H126M54-196H90M126-196H162M126-276H162M54-36H90M90-76H126M54-116H90M90-156H126M126-36H162" />
      <path fill="#093d2c" d="M0-380H56V0H0Z" />
      <path fill="#092c22" d="M0-380H8V0H0ZM56-380H68V0H56Z" opacity=".55" />
      {heads.map(([x, y], i) => <use key={y} href={`#${leaves}`} transform={`translate(${x} ${y}) rotate(${i * 137})`} />)}
      {heads.map(([x, y, size], i) => (
        <use key={y} href={`#${bloom}`} className="dark:opacity-70" color={["#7954ca", "#ab8beb", "#efedfa", "#9482ef"][i % 4]} transform={`translate(${x} ${y}) scale(${size}) rotate(${i * 57})`} />
      ))}
      <g className="dark:hidden" transform={view.small ? "translate(85 -143) rotate(-18) scale(.82)" : "translate(78 -232) rotate(-48)"}>
        <path fill="#362139" opacity=".34" transform="translate(9 5)" d="M0-53Q17-41 37-37Q39-16 53 0Q40 16 37 37Q16 40 0 53Q-17 40-37 37Q-40 16-53 0Q-40-16-37-37Q-16-40 0-53" />
        {[0, 90, 180, 270].map((turn) => (
          <g key={turn} transform={`rotate(${turn})`}>
            <path fill="#fffdf4" d="M0 0V-53Q17-41 37-37Z" />
            <path fill="#5a308e" d="M0 0L37-37Q39-16 53 0Z" />
          </g>
        ))}
        <circle r="3.5" fill="#e8bb63" />
      </g>
      <g className="hidden dark:block" transform={view.small ? "translate(78 -144) rotate(10)" : "translate(80 -219) rotate(8) scale(.9)"}>
        <path d="M0 52V-49Q0-61-10-61T-20-50" fill="none" stroke="#f7c37a" strokeWidth="5" strokeLinecap="round" />
        <path d="M0 52L-17-34L-8-38L0-33L9-37L17-32Z" fill="#ad89eb" />
        <path d="M0 52L-8-38L0-33L9-37Z" fill="#f2e9ff" />
        <path d="M0 52L0-33L9-37Z" fill="#6640a4" />
        <path d="M-14-20H14V-12H-14Z" fill="#522b89" />
        <circle cy="-16" r="2.6" fill="#f7c37a" />
      </g>
      {[-276, -184, -92].map((y) => <Lamp key={y} x={54} y={y} r={4.6} />)}
    </g>
  );
}

/** Rome. Curved marble seating and the dark stone inlay of the Foro Italico. */
export function Marble(view: CourtView) {
  const at = view.phone ? "translate(80 -65) scale(.51)" : view.small ? "translate(64 -61) scale(.54)" : "translate(410 -61) scale(1.01)";
  const tier = (r: number, width: number, color: string, night?: string) => (
    <path key={r} d={`M${r} 0A${r} ${r} 0 0 1 0 ${r}`} stroke={color} className={night} strokeWidth={width} />
  );
  return (
    <g transform={at} fill="none">
      {tier(500, 188, "#af8e77", "dark:stroke-[#443944]")}
      {tier(428, 38, "#fff1da", "dark:stroke-[#ccac8d]")}
      {[471, 512, 553].map((r) => tier(r, 33, "#f9e8ce", "dark:stroke-[#8d8184]"))}
      {Array.from({ length: 7 }, (_, i) => (
        <path key={i} transform={`rotate(${i * 10 + 16})`} d="M495 0H529M454 40L486 43M536 47L568 50" stroke="#c7aa91" strokeWidth="2" />
      ))}
      {tier(444, 2, "#483933")}
      {tier(412, 2, "#483933")}
      {Array.from({ length: 13 }, (_, i) => (
        <path key={i} transform={`rotate(${i * 5 + 16})`} d="M439-19V11H425V-4H432V4M417 19V-11H432" stroke="#483933" strokeWidth="3.5" />
      ))}
      {[26, 36, 46, 56, 66].map((angle) => (
        <g key={angle} transform={`rotate(${angle})`}>
          <Lamp x={451} y={0} r={4.5} />
        </g>
      ))}
    </g>
  );
}

/** Melbourne. A green and cream tram on the tracks beside the park. */
export function Tram(view: CourtView) {
  return (
    <g transform={edge(view, "translate(593 316) rotate(26)")}>
      <path fill="#536778" className="dark:fill-[#182835]" d="M0-490H300V0H0Z" />
      <path fill="#d9d6c7" className="dark:fill-[#789294]" d="M0-490H17V0H0Z" />
      <path stroke="#293e4c" strokeWidth="6" d="M56-460V0M89-460V0M146-380V0M179-380V0" />
      <path stroke="#b2c3c4" strokeWidth="2" d="M58-460V0M91-460V0M148-380V0M181-380V0" />
      <path stroke="#efbd59" strokeWidth="3" d="M28-460V0" />
      <path d="M0-490H12V0H0Z" fill="#38775a" />
      <g transform={view.phone ? "translate(69 -159) scale(.75)" : "translate(72 -141) scale(.91)"}>
        <rect x="-20" y="-74" width="60" height="168" rx="16" fill="#142531" opacity=".56" />
        <rect x="-30" y="-86" width="60" height="178" rx="17" fill="#074b37" />
        <rect x="-28" y="-80" width="56" height="159" rx="14" fill="#f7d179" className="dark:fill-[#14353a]" />
        <path fill="#103443" className="dark:fill-[#fff6b2]" d="M-25 59H25V67Q23 74 11 74H-11Q-23 74-25 67ZM-25-57H25V-66Q23-73 11-73H-11Q-23-73-25-66Z" />
        <path stroke="#ffe0a2" className="dark:stroke-[#5b452a]" strokeWidth="2" d="M-10 57V75M10 57V75M-10-57V-75M10-57V-75" />
        <path stroke="#1d4751" className="dark:stroke-[#fff6b2]" strokeWidth="52" strokeDasharray="12 3" d="M0-58V60" />
        <rect x="-21" y="-62" width="42" height="122" rx="10" fill="#fff2cf" className="dark:fill-[#15423c]" />
        <rect x="-17" y="-58" width="34" height="113" rx="7" fill="#127359" />
        <path d="M-13-47H13M-13-40H13M-13-33H13M-13 34H13M-13 41H13M-13 48H13" stroke="#00493b" strokeWidth="3" />
        <path d="M0-25L13-1L0 23L-13-1ZM-18 0H18" fill="none" stroke="#ffe1a0" strokeWidth="2.5" />
        <circle cy="85" r="3.6" fill="#fffbd4" />
        <path className="hidden dark:block" d="M-7 88L-34 170H34L7 88Z" fill="#ffe097" opacity=".3" />
        <Lamp x={0} y={85} r={5} />
        <Lamp x={-15} y={-79} r={3} color="#ff4327" />
        <Lamp x={15} y={-79} r={3} color="#ff4327" />
      </g>
      <path d="M72-440V-72M6-265H180" stroke="#152430" strokeWidth="1.5" opacity=".7" />
      <path d="M7-251L73-265H7Z" stroke="#26394b" fill="none" strokeWidth="3" />
      <circle cx="7" cy="-265" r="6" fill="#26394b" />
    </g>
  );
}

/** Miami. The edge of the beach with a pair of striped sun beds by the water. */
export function Beach(view: CourtView) {
  return (
    <g transform={edge(view, "translate(568 316) rotate(39) scale(.9)")}>
      <path fill="#ffe8b4" className="dark:fill-[#ab9683]" d="M0-390H320V0H0Z" />
      <path fill="#e7bb85" className="dark:fill-[#71605e]" d="M0-390H9V0H0Z" />
      <path fill="#7edbca" className="dark:fill-[#288c99]" d="M85-315Q72-201 97-151T95-45T76 0H280V-315Z" />
      <path fill="#13afbb" className="dark:fill-[#085068]" d="M96-300Q89-207 119-160T120-48T93 0H280V-300Z" />
      <path fill="none" stroke="#fffdf2" className="dark:stroke-[#b1eeee]" strokeWidth="5" strokeLinecap="round" d="M84-213Q85-190 95-167M101-155Q129-111 104-72T91-42" />
      <g className="dark:hidden" transform="translate(54 -117) rotate(-7) scale(.84)">
        {[-26, 26].map((y) => (
          <g key={y} transform={`translate(0 ${y})`}>
            <rect x="-33" y="-10" width="80" height="34" fill="#925431" opacity=".35" />
            <rect x="-40" y="-17" width="80" height="34" rx="3" fill="#fffdf5" />
            <path stroke="#ef6d69" strokeWidth="27" strokeDasharray="7 7" d="M-36 0H37" />
            <path fill="#85373d" opacity=".28" d="M-18-14H-12V14H-18Z" />
          </g>
        ))}
      </g>
      <g className="dark:hidden" transform="translate(43 -199) rotate(15) scale(.85)">
        <circle cx="10" cy="7" r="36" fill="#84443a" opacity=".35" />
        <circle r="36" fill="#ff807d" />
        {[0, 60, 120, 180, 240, 300].map((turn) => (
          <path key={turn} transform={`rotate(${turn})`} fill="#fffdf1" d="M0 0V-36A36 36 0 0 1 18-31.2Z" />
        ))}
        <circle r="3" fill="#dd484e" />
      </g>
      <g className="hidden dark:block" fill="#533e41">
        {[[37, -246], [53, -216], [41, -186], [65, -157], [59, -123], [88, -99], [87, -64]].map(([x, y], i) => (
          <path key={i} transform={`translate(${x} ${y}) rotate(${i * 4 - 13}) scale(${i % 2 ? 1 : -1} 1)`} opacity={i === 6 ? 0.25 : 0.58}
            d="M-4-6C-3-13 5-13 4-6Q2-2 5 2C6 11-7 11-4 1ZM-5 10a2 2 0 1 0 4 0a2 2 0 1 0-4 0M0 11h2v2H0ZM3 10h2v2H3Z" />
        ))}
      </g>
    </g>
  );
}
