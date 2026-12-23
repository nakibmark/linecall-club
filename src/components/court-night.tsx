/** A small steady light, with two flat rings of light on the surface around it. */
export function Lamp({ x, y, r, color = "#ffba54" }: { x: number; y: number; r: number; color?: string }) {
  return (
    <g transform={`translate(${x} ${y})`} fill={color} className="hidden dark:block">
      <circle r={r * 4} opacity=".16" />
      <circle r={r * 2} opacity=".38" />
      <circle r={r} fill="#fff4c7" />
    </g>
  );
}

/** A desert moth among the flowers at Indian Wells. */
export function Moth({ small }: { small: boolean }) {
  return (
    <g className="hidden dark:block" transform={small ? "translate(233 94) rotate(29) scale(.61)" : "translate(662 252) rotate(-28)"}>
      <path d="M-2-11Q-4-23-14-25M2-11Q4-23 14-25" fill="none" stroke="#ffe9bd" strokeWidth="1.6" />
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
  );
}

/** The last drops of a shower between Toronto's maple leaves. */
export function Rain({ small }: { small: boolean }) {
  const drops = small ? [[213, 83, 27], [159, 65, 12], [257, 20, 17]] : [[657, 255, 32], [568, 199, 16], [760, 235, 24], [692, 313, 18]];
  return (
    <g className="hidden dark:block" fill="none" stroke="#cdeaff" strokeWidth="1.4">
      {drops.map(([x, y, r]) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <circle r={r} opacity=".28" strokeDasharray={`${r * 3.8} 3 ${r * 1.8} 10`} />
          <circle r={r * 0.57} opacity=".5" />
          <circle r="2" fill="#e6ffff" />
        </g>
      ))}
    </g>
  );
}

/** The fan in Madrid, tied up by its tassel. */
export function FoldedFan({ small }: { small: boolean }) {
  return (
    <g className="hidden dark:block" transform={small ? "translate(215 120) rotate(-67) scale(.64)" : "translate(673 267) rotate(-68)"}>
      <path d="M0 8L-22-110H27L9 9Z" opacity=".35" />
      <path d="M0 0L-23-115H23Z" fill="#0a8e87" />
      <path d="M-1 0L-12-115H0ZM0 0L12-115H23Z" fill="#32c7b3" />
      <path d="M-20-104H20" stroke="#ffe9b2" strokeWidth="6" />
      <path d="M0 0L-23-115M0 0L23-115" stroke="#41251a" strokeWidth="6" strokeLinecap="round" />
      <g transform={small ? "rotate(12)" : "rotate(48)"}>
        <path d="M0 0Q26 22 44-2T76-4" stroke="#f4bb63" strokeWidth="3" fill="none" />
        <path d="M73-5L84-11L104 12L85 19Z" fill="#efac4d" />
        <circle cx="77" cy="-6" r="6" fill="#ffe6a6" />
      </g>
      <circle r="6" fill="#f0c36f" />
    </g>
  );
}

/** A late cab passing the fence at the edge of the New York court. */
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
