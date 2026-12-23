export type CourtView = { small: boolean; phone: boolean };

/*
 * What turns up once it's dark: one small thing for each court, in the open
 * space under the racket. On a phone that's between the actions and the line.
 * On a card it's clear of all three calls. Everything is drawn around 0, 0,
 * about 100 across.
 */
const spot = ({ small, phone }: CourtView) => (phone ? "translate(208 36) scale(.62)" : small ? "translate(222 98) scale(.62)" : "translate(710 248) scale(.96)");

/** A small steady light, with two flat rings of light on the surface around it. */
function Lamp({ x, y, r, color = "#ffba54" }: { x: number; y: number; r: number; color?: string }) {
  return (
    <g transform={`translate(${x} ${y})`} fill={color}>
      <circle r={r * 4} opacity=".16" />
      <circle r={r * 2} opacity=".38" />
      <circle r={r} fill="#fff4c7" />
    </g>
  );
}

/** Paris: a black cat that has stolen a croissant, and its paw prints in the clay. */
export function Cat(view: CourtView) {
  // Pairs of prints along the way it came in, from the right edge of the picture.
  const prints = [[36, 24, 104], [56, 27, 94], [76, 25, 84], [96, 19, 74], [115, 10, 64]];
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      {prints.map(([x, y, turn], i) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${turn - 180}) translate(${i % 2 ? 5 : -5} 0)`} fill="#2a0c04" opacity=".6">
          <path d="M0-1Q5 0 4.6 4Q3 6.4 0 5.4Q-3 6.4-4.6 4Q-5 0 0-1Z" />
          <path d="M-5-2.4h.1M-2-5.4h.1M2-5.4h.1M5-2.4h.1" stroke="#2a0c04" strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
      <path transform="translate(4 6)" d="M-20-8Q-4-24 14-18Q34-10 31 8Q26 24 4 22Q-18 22-24 8Z" opacity=".34" />
      <path d="M24 6Q46 14 44-6Q42-20 30-19" fill="none" stroke="#16131a" strokeWidth="7.5" strokeLinecap="round" />
      <path d="M-14-10Q2-22 17-16Q33-8 29 8Q22 20 2 18Q-14 16-18 6Z" fill="#16131a" />
      <path d="M-14 12Q-26 17-32 14M-15-9Q-26-15-33-10" fill="none" stroke="#16131a" strokeWidth="7" strokeLinecap="round" />
      <path d="M-6-15Q8-18 20-10M-4 14Q10 17 22 8" fill="none" stroke="#4a4353" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M-31-12Q-34-24-24-22L-15-16Q-7-9-8 1Q-8 11-16 15L-25 20Q-34 21-31 9Q-34-1-31-12Z" fill="#211d27" />
      <path d="M-29-18L-22-17L-27-11ZM-29 15L-22 13L-27 8Z" fill="#8d5a66" />
      <path d="M-23-10Q-14-11-15-3Q-23-2-23-10ZM-23 8Q-14 9-15 1Q-23 0-23 8Z" fill="#ffdc4a" />
      <path d="M-21-8.4L-17-4.6M-21 6.4L-17 2.6" stroke="#16131a" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M-28-1L-25-3V1Z" fill="#e58c93" />
      <g transform="translate(-51 2) rotate(82)">
        <path transform="translate(3 6)" d="M-21 9Q-17-13 0-13T21 9Q15 11 11 5Q6-1 0-1T-11 5Q-15 11-21 9Z" opacity=".34" />
        <path d="M-21 9Q-17-13 0-13T21 9Q15 11 11 5Q6-1 0-1T-11 5Q-15 11-21 9Z" fill="#e09a45" />
        <path d="M-17-4L-10 4M-9-11L-5 0M9-11L5 0M17-4L10 4" stroke="#a55f21" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M-13-6Q-11-9-8-10M-3-11H3M10-9Q13-7 14-4" fill="none" stroke="#ffd28a" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M-27 3h.1M-22-12h.1M27 14h.1M6 14h.1" stroke="#ffd28a" strokeWidth="2.6" strokeLinecap="round" />
      </g>
    </g>
  );
}

/** La Défense: the cat's mouse is hiding here, caught in the spotlight with some cheese. */
export function Mouse(view: CourtView) {
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <circle r="54" fill="#fff3cf" opacity=".12" />
      <circle r="47" fill="#fff3cf" opacity=".2" />
      <path d="M20 4Q38 12 34-6T52-20" fill="none" stroke="#d99aa0" strokeWidth="3" strokeLinecap="round" />
      <path transform="translate(3 6)" d="M-12-9Q4-19 18-9Q26 0 18 10Q4 20-12 10Q-26 6-30 0Q-26-5-12-9Z" opacity=".34" />
      <path d="M-14-9L-19-15M-14 10L-19 16M12-10L15-16M12 11L15 17" stroke="#d99aa0" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M-12-9Q4-19 18-9Q26 0 18 10Q4 20-12 10Q-26 6-30 0Q-26-5-12-9Z" fill="#a9a6b3" />
      <path d="M2-12Q14-12 19-4" fill="none" stroke="#cbc9d3" strokeWidth="2" strokeLinecap="round" />
      <circle cx="-9" cy="-11" r="8" fill="#a9a6b3" />
      <circle cx="-9" cy="12" r="8" fill="#a9a6b3" />
      <circle cx="-9.6" cy="-11.4" r="5" fill="#e6aab2" />
      <circle cx="-9.6" cy="12.4" r="5" fill="#e6aab2" />
      <path d="M-20-3.6h.1M-20 4h.1" stroke="#17141c" strokeWidth="4" strokeLinecap="round" />
      <circle cx="-30.5" r="2.4" fill="#e58c93" />
      <g transform="translate(-45 1) rotate(-8)">
        <path transform="translate(3 5)" d="M-9-13L11-2L-7 14Z" opacity=".3" />
        <path d="M-9-13L11-2L-7 14Z" fill="#ffcf4a" />
        <path d="M-9-13L-13-10L-11 16L-7 14Z" fill="#e39f2b" />
        <path d="M-4-4h.1M1 1h.1M-4 6h.1" stroke="#dd9a28" strokeWidth="4.4" strokeLinecap="round" />
      </g>
    </g>
  );
}

/** Toronto: a raccoon with a donut. */
export function Raccoon(view: CourtView) {
  const tail = "M18 6Q40 18 50 2T44-24";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <path transform="translate(4 7)" d="M-18-15Q4-24 20-13Q32 2 20 15Q4 25-18 16Q-40 14-38 0Q-40-13-18-15Z" opacity=".34" />
      <path d={tail} fill="none" stroke="#8b8d96" strokeWidth="14" strokeLinecap="round" />
      <path d={tail} fill="none" stroke="#24232b" strokeWidth="14" strokeDasharray="0 12 7 8 7 8 7 8 30" />
      <path d="M-16-14L-31-15M-16 14L-31 16M14-13L20-20M14 14L20 21" stroke="#24232b" strokeWidth="7" strokeLinecap="round" />
      <path d="M-16-12Q2-24 18-14Q32 0 18 15Q2 24-16 13Z" fill="#8b8d96" />
      <path d="M-6-9Q6-13 17-6M-6 9Q6 13 17 7M-4 0H20" fill="none" stroke="#6c6e78" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M-15-19Q-7-24-6-14L-10-8ZM-15 20Q-7 25-6 15L-10 9Z" fill="#24232b" />
      <path d="M-14-17Q-5-10-6 0Q-5 11-14 18Q-24 17-29 9Q-37 5-38 0Q-37-4-29-8Q-24-16-14-17Z" fill="#a5a7b0" />
      <path d="M-20-15Q-13-9-17-2H-25Q-29-8-20-15ZM-20 16Q-13 10-17 3H-25Q-29 9-20 16Z" fill="#24232b" />
      <path d="M-13-15Q-9-8-13-2M-13 16Q-9 9-13 3" fill="none" stroke="#f2f2f4" strokeWidth="3" strokeLinecap="round" />
      <path d="M-20-7h.1M-20 8h.1" stroke="#ffe9a8" strokeWidth="4.6" strokeLinecap="round" />
      <path d="M-20-7h.1M-20 8h.1" stroke="#17141c" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="-37" cy=".4" r="3" fill="#17141c" />
      <g transform="translate(-53 1)">
        <circle cx="3" cy="6" r="11" fill="none" stroke="#000" strokeWidth="10" opacity=".3" />
        <circle r="10.6" fill="none" stroke="#d99a55" strokeWidth="11.4" />
        <circle r="10.6" fill="none" stroke="#ff8fb4" strokeWidth="8" />
        <path d="M-10-5l2-3M-4-11l3 1M7-9l1 3M11 1l-1 3M5 10l-3 1M-7 8l-2-2M-12 2l1 3" stroke="#fff6df" strokeWidth="2" strokeLinecap="round" />
      </g>
    </g>
  );
}

/** Cincinnati: a flying pig, the city's mascot. Its shadow is well below it. */
export function FlyingPig(view: CourtView) {
  const wing = "M-4-9Q-10-27 2-44Q6-36 9-38Q11-30 15-31Q15-24 19-23Q17-14 10-9Z";
  const body = "M-16-13Q4-20 20-11Q29 0 20 12Q4 20-16 13Q-30 11-31 0Q-30-11-16-13Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <g transform="translate(16 26) rotate(14) scale(.94)" opacity=".3">
        <path d={body} />
        <path d={wing} />
        <path d={wing} transform="scale(1 -1)" />
      </g>
      <g transform="rotate(14)">
        <path d="M24 0Q34-7 34 1T41 2Q44-5 38-6" fill="none" stroke="#f08ba6" strokeWidth="3" strokeLinecap="round" />
        <path d="M-14-12L-20-19M-14 12L-20 19M16-12L22-18M16 12L22 18" stroke="#e67c99" strokeWidth="6.4" strokeLinecap="round" />
        <path d={body} fill="#f8a5ba" />
        <path d="M0-14Q14-14 21-5" fill="none" stroke="#ffd0db" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M-15-13L-8-20L-5-8ZM-15 13L-8 20L-5 8Z" fill="#e67c99" />
        <path d="M-22-6h.1M-22 6h.1" stroke="#2a1620" strokeWidth="4" strokeLinecap="round" />
        <ellipse cx="-32" rx="5" ry="7" fill="#e67c99" />
        <path d="M-33-2.6h.1M-33 2.6h.1" stroke="#a34a66" strokeWidth="2.6" strokeLinecap="round" />
        {[1, -1].map((side) => (
          <g key={side} transform={`scale(1 ${side})`}>
            <path d={wing} fill="#fffaf2" />
            <path d="M1-14Q0-26 4-34M6-13Q8-22 10-29M11-12Q13-18 15-22" fill="none" stroke="#cfd3e4" strokeWidth="2" strokeLinecap="round" />
          </g>
        ))}
      </g>
    </g>
  );
}

/** Madrid: churros and hot chocolate, the way a late night there ends. */
export function Churros(view: CourtView) {
  const churros = [[-12, -8, -24], [-4, 2, -30], [5, 11, -22]];
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <ellipse cx="-11" cy="9" rx="35" ry="33" opacity=".32" />
      <circle cx="-16" cy="2" r="33" fill="#f6f0e6" />
      <circle cx="-16" cy="2" r="25" fill="none" stroke="#ddd2c1" strokeWidth="2" />
      <g transform="translate(-14 1)">
        {churros.map(([x, y, turn]) => (
          <g key={x} transform={`translate(${x} ${y}) rotate(${turn})`}>
            <path d="M-19 3H21" stroke="#8a4b17" strokeWidth="9" strokeLinecap="round" opacity=".5" />
            <path d="M-20 0H20" stroke="#d98a37" strokeWidth="9" strokeLinecap="round" />
            <path d="M-20-1.8H20M-20 1.8H20" stroke="#f3bb6c" strokeWidth="1.8" strokeLinecap="round" strokeDasharray="7 2" />
          </g>
        ))}
      </g>
      <ellipse cx="38" cy="7" rx="21" ry="20" opacity=".32" />
      <path d="M46-14Q60-22 61-10Q60-1 50-4" fill="none" stroke="#f6f0e6" strokeWidth="4.6" />
      <circle cx="34" cy="1" r="19" fill="#f6f0e6" />
      <circle cx="34" cy="1" r="14.6" fill="#4a2413" />
      <path d="M26-2Q31-8 38-6" fill="none" stroke="#8a5334" strokeWidth="2.6" strokeLinecap="round" />
    </g>
  );
}

/** Shanghai: a steamer of soup dumplings. */
export function Dumplings(view: CourtView) {
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <circle cx="6" cy="8" r="42" opacity=".32" />
      <circle r="42" fill="#c98f4c" />
      <circle r="42" fill="none" stroke="#8f5c28" strokeWidth="2.4" />
      <circle r="35" fill="#f0d29a" stroke="#a87236" strokeWidth="3" />
      <path d="M-24-25V25M-12-32V32M0-34V34M12-32V32M24-25V25" stroke="#d3aa68" strokeWidth="2.4" />
      {[[0, 0], ...[-90, -18, 54, 126, 198].map((a) => [Math.round(Math.cos((a * Math.PI) / 180) * 22), Math.round(Math.sin((a * Math.PI) / 180) * 22)])].map(([x, y], n) => (
        <g key={n} transform={`translate(${x} ${y}) rotate(${n * 25}) scale(${n ? 1 : 0.94})`}>
          <circle cx="1" cy="2" r="10.6" fill="#a87236" opacity=".5" />
          <circle r="10.4" fill="#fffaf0" />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((turn) => <path key={turn} transform={`rotate(${turn})`} d="M0-2Q3-5 1.6-8.6" fill="none" stroke="#d8c6ad" strokeWidth="1.5" strokeLinecap="round" />)}
          <circle r="1.9" fill="#d8c6ad" />
        </g>
      ))}
    </g>
  );
}

/** Indian Wells: a moth on a fallen bougainvillea flower. */
export function Moth(view: CourtView) {
  const petal = "M0 1C-9-2-10-12 0-19C10-12 9-2 0 1Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <g transform="translate(-14 6) scale(1.7)">
        {[10, 130, 250].map((turn) => <path key={turn} transform={`translate(2.4 4) rotate(${turn})`} d={petal} opacity=".3" />)}
        {[10, 130, 250].map((turn) => (
          <g key={turn} transform={`rotate(${turn})`}>
            <path d={petal} fill="#ff6fb6" />
            <path d="M0-3V-14" stroke="#c22a7c" strokeWidth=".9" opacity=".6" />
          </g>
        ))}
        <circle r="2.8" fill="#fff8e6" />
      </g>
      <g transform="translate(12-6) rotate(38)">
        <path transform="translate(3 6)" d="M0-10Q18-24 37-18Q37 6 18 21Q12 25 0 12Q-12 25-18 21Q-37 6-37-18Q-18-24 0-10Z" opacity=".3" />
        <path d="M-2-11Q-4-23-14-25M2-11Q4-23 14-25" fill="none" stroke="#ffe9bd" strokeWidth="1.8" />
        {[-1, 1].map((side) => (
          <g key={side} transform={`scale(${side} 1)`}>
            <path d="M1 0Q36-4 19 21Q14 26 4 14Z" fill="#dca584" />
            <path d="M0-10Q16-22 35-18Q36 2 10 13L0 5Z" fill="#f7e2b4" />
            <path d="M11-15Q14-2 25 3M19-18Q22-7 31-5" stroke="#945e64" strokeWidth="3" fill="none" />
            <circle cx="9" cy="-4" r="3" fill="#683d4e" />
          </g>
        ))}
        <ellipse rx="3.4" ry="17" fill="#e3b179" />
      </g>
    </g>
  );
}

/** New York: a late cab going by. */
export function Cab({ small }: { small: boolean }) {
  return (
    <g className="hidden dark:block" transform={small ? "translate(146 136) rotate(-38) scale(.64)" : "translate(542 316) rotate(-23)"}>
      <path d="M0 0H350V150H0Z" fill="#192537" />
      <path d="M0 4H350" stroke="#7f889a" strokeWidth="8" />
      <path d="M12 82H320" stroke="#f8ead0" strokeWidth="4" strokeDasharray="36 30" opacity=".7" />
      <g transform={small ? "translate(119 39) scale(.68)" : "translate(171 37) scale(.88)"}>
        <path d="M-54-14L-136-40V40L-54 14Z" fill="#ffda7f" opacity=".19" />
        <rect x="-59" y="-25" width="118" height="50" rx="12" fill="#efaa27" />
        <path d="M-33-19Q-39 0-33 19H37Q42 0 37-19Z" fill="#263745" />
        <rect x="-19" y="-15" width="45" height="30" rx="4" fill="#ffbf36" />
        <path d="M3-10V10" stroke="#ffeecd" strokeWidth="9" />
        {[-15, 15].map((y) => (
          <g key={y}>
            <Lamp x={-56} y={y} r={4} />
            <Lamp x={56} y={y} r={3} color="#ff4327" />
          </g>
        ))}
      </g>
    </g>
  );
}

/** Melbourne: a pair of the little penguins that come ashore at St Kilda, out to see the city lights. */
export function Penguins(view: CourtView) {
  const flipper = "M-6-10Q-1-19 13-23Q17-19 14-15Q9-10 5-8Z";
  const body = "M-13-9Q5-18 17-8Q24 0 17 8Q5 18-13 9Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      {[[6, -13, 7], [-4, 18, -8]].map(([x, y, turn]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(1.22)`}>
          <path transform={`translate(3 5) rotate(${turn})`} d={body} opacity=".34" />
          <g transform={`rotate(${turn})`}>
            <path d="M15-6L23-8M15 6L23 8" stroke="#ff9d5c" strokeWidth="5" strokeLinecap="round" />
            {[1, -1].map((side) => <path key={side} transform={`scale(1 ${side})`} d={flipper} fill="#16203a" stroke="#f3f8ff" strokeWidth="1.3" strokeLinejoin="round" />)}
            <path d={body} fill="#f3f8ff" />
            <path d="M-13-6.4Q5-12.6 17-4.6Q21 0 17 4.6Q5 12.6-13 6.4Z" fill="#16203a" />
            <circle cx="-15" r="10" fill="#16203a" />
            <path d="M-23-5.4Q-19-9.6-14-8.4Q-13-4-18-3.2Q-22-3-23-5.4ZM-23 5.4Q-19 9.6-14 8.4Q-13 4-18 3.2Q-22 3-23 5.4Z" fill="#f3f8ff" />
            <path d="M-19-5.8h.1M-19 5.8h.1" stroke="#16203a" strokeWidth="2.6" strokeLinecap="round" />
            <path d="M-23.4-3L-32 0L-23.4 3Z" fill="#ff9d5c" />
          </g>
        </g>
      ))}
    </g>
  );
}

/** Miami: a sea turtle just out of its nest, leaving a trail of sand. */
export function Turtle(view: CourtView) {
  const front = "M-15-13Q-22-34-6-46Q2-48 0-38Q-4-26 3-17Z";
  const back = "M17-13Q28-24 36-19Q35-9 24-6Z";
  const shell = "M-21 0Q-18-19 3-21Q24-17 29 0Q24 17 3 21Q-18 19-21 0Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      {[[50, 9, 10], [68, 11, 4], [86, 11, -4], [104, 9, -10], [122, 5, -14]].map(([x, y, turn]) => (
        <path key={x} transform={`translate(${x} ${y}) rotate(${turn})`} d="M-3-13q8-3 8-11M-3 13q8 3 8 11M-5 0h7" fill="none" stroke="#f1d6a0" strokeWidth="3.4" strokeLinecap="round" opacity=".62" />
      ))}
      <g transform="translate(4 9) rotate(12) scale(.9)" opacity=".34">
        <path d={shell} />
        <path d={front} />
        <path d={front} transform="scale(1 -1)" />
      </g>
      <g transform="translate(0 3) rotate(12) scale(.9)">
        {[1, -1].map((side) => (
          <g key={side} transform={`scale(1 ${side})`}>
            <path d={front} fill="#9cc46c" />
            <path d={back} fill="#9cc46c" />
            <path d="M-11-24h.1M-8-33h.1M-3-41h.1M27-14h.1" stroke="#6b9446" strokeWidth="4.6" strokeLinecap="round" />
          </g>
        ))}
        <path d="M-18-8Q-34-13-41-4Q-43 0-41 4Q-34 13-18 8Z" fill="#9cc46c" />
        <path d="M-33-6.4h.1M-33 6.4h.1" stroke="#17241c" strokeWidth="5" strokeLinecap="round" />
        <path d="M-34-7.4h.1M-34 5.4h.1" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" />
        <path d={shell} fill="#e0ad62" />
        <path d="M-16 0Q-13-14 3-16Q19-13 23 0Q19 13 3 16Q-13 14-16 0Z" fill="#9b5f2e" />
        <path d="M-16 0L-9-6H1L7 0L1 6H-9ZM7 0H12L17-6M12 0L17 6M-9-6L-10-12M1-6L4-16M-9 6L-10 12M1 6L4 16" fill="none" stroke="#e0ad62" strokeWidth="2" strokeLinejoin="round" />
      </g>
    </g>
  );
}

/** Monte Carlo: a toy sailboat left on its side, with its sails in the colors of the flag and the cabin lights on. */
export function Sailboat(view: CourtView) {
  const main = "M3-46Q36-14 41 12H3Z";
  const jib = "M-3-40Q-20-10-35 12H-3Z";
  const hull = "M-47 17H49Q42 41 25 42H-21Q-39 39-47 17Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <g transform="translate(4 11) rotate(-13) scale(.84)" opacity=".34">
        <path d={main + jib + hull} />
      </g>
      <g transform="translate(0 4) rotate(-13) scale(.84)">
        <path d="M0 18V-50" stroke="#c98f4c" strokeWidth="4" strokeLinecap="round" />
        <path d="M1-52L17-47L1-42Z" fill="#e5383b" />
        <path d={main} fill="#fffaf0" />
        <path d="M3-22Q15-20 25-23M3-4Q20-2 36-5" fill="none" stroke="#d9d0c0" strokeWidth="1.8" />
        <path d={jib} fill="#e5383b" />
        <path d={hull} fill="#1f4a78" />
        <path d="M-47 17H49L46 24H-44Z" fill="#d9a566" />
        <path d="M-37 34H38Q32 41 25 42H-21Q-31 41-37 34Z" fill="#e5383b" />
        {[-20, 1, 22].map((x) => <Lamp key={x} x={x} y={29} r={2.5} />)}
      </g>
    </g>
  );
}

/** Rome: a scooter out for the evening. */
export function Scooter(view: CourtView) {
  const body = "M2-8Q8-18 24-18Q42-14 46 0Q42 14 24 18Q8 18 2 8Z";
  return (
    <g className="hidden dark:block" transform={spot(view)}>
      <g transform="translate(6 2) rotate(16) scale(1.08)">
        <path d="M-36-5L-90-27V27L-36 5Z" fill="#ffda7f" opacity=".19" />
        <g transform="translate(2 8)" opacity=".34">
          <path d={body} />
          <path d="M-52 0Q-40-10-20-8H6V8H-20Q-40 10-52 0Z" />
        </g>
        <path d="M-53 0Q-52-4-46-4H-34V4H-46Q-52 4-53 0Z" fill="#17171c" />
        <path d="M-49 0Q-46-8-34-7L-22-5V5L-34 7Q-46 8-49 0Z" fill="#8fdcc8" />
        <path d="M-24-8H8V8H-24Z" fill="#4d9c8b" />
        <path d="M-14-6V6M-9-6V6M-4-6V6" stroke="#2f6f62" strokeWidth="2" />
        <path d="M-27-13Q-32 0-27 13Q-19 12-18 0Q-19-12-27-13Z" fill="#b6efdf" />
        <path d={body} fill="#8fdcc8" />
        <path d="M12-14Q26-18 38-8M12 14Q26 18 38 8" fill="none" stroke="#d3f7ec" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M0-6Q2-9 8-9H28Q36-7 36 0Q36 7 28 9H8Q2 9 0 6Z" fill="#7d4224" />
        <path d="M17-8V8" stroke="#552a14" strokeWidth="1.8" />
        <path d="M-19-22Q-29-10-29 0Q-29 10-19 22" fill="none" stroke="#e8edf0" strokeWidth="4.4" strokeLinecap="round" />
        <path d="M-20-20L-15-26M-20 20L-15 26" stroke="#17171c" strokeWidth="5.4" strokeLinecap="round" />
        <Lamp x={-32} y={0} r={4.4} />
        <Lamp x={46} y={0} r={2.8} color="#ff4327" />
      </g>
    </g>
  );
}

/** London: a fox asleep on the grass. */
export function Fox(view: CourtView) {
  const tail = "M35 0Q41 31 9 36Q-18 39-33 25";
  return (
    <g className="hidden dark:block" transform={`${spot(view)} scale(.92)`}>
      <path transform="translate(4 7)" d="M-33 8Q-38-24-6-33Q30-38 41-8Q47 28 14 42Q-22 48-38 28Z" opacity=".34" />
      <path d="M-30 8Q-36-23-6-31Q28-36 38-8Q42 20 14 30Q-10 36-26 24Z" fill="#dd6f2c" />
      <path d="M-12-23Q14-32 27-9" fill="none" stroke="#f39a5c" strokeWidth="3" strokeLinecap="round" />
      <path d="M31 6Q26-10 12-6Q0 0 6 14" fill="none" stroke="#b04c18" strokeWidth="2.6" strokeLinecap="round" />
      <path d={tail} fill="none" stroke="#b04c18" strokeWidth="19" strokeLinecap="round" />
      <path d={tail} fill="none" stroke="#ee8a42" strokeWidth="15.4" strokeLinecap="round" />
      <path d="M-20 33.4Q-28 30-34 24" fill="none" stroke="#fff3e2" strokeWidth="15.4" strokeLinecap="round" />
      <g transform="translate(-17 3) rotate(-32)">
        <path d="M-1-13L9-28L15-8ZM-1 13L9 28L15 8Z" fill="#3a1b14" />
        <path d="M3-13L9-22L12-9ZM3 13L9 22L12 9Z" fill="#e9a58c" />
        <path d="M-23 0Q-13-7-7-15Q4-20 13-12Q19 0 13 12Q4 20-7 15Q-13 7-23 0Z" fill="#ee8a42" />
        <path d="M-23 0Q-13-7-7-15Q-3-7-11 0Q-3 7-7 15Q-13 7-23 0Z" fill="#fff3e2" />
        <path d="M-5-8Q-1-5 3-8M-5 8Q-1 5 3 8" fill="none" stroke="#3a1b14" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="-22" r="3.4" fill="#2a1512" />
      </g>
    </g>
  );
}
