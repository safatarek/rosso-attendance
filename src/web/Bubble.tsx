import type { Status } from "./api";
import { initials } from "./ui";

type Dot = { id: string; name: string; status: Status };
const SIZE = 400;
const MID = SIZE / 2;
const RING = 138;

/**
 * Everyone: inside, outside, or on the line when their phone has gone quiet. Places inside the ring are only a tidy
 * arrangement: the system does not know, or show, where in the workshop someone stands.
 */
export function Bubble({ people }: { people: Dot[] }) {
  const inside = people.filter((d) => d.status === "in");
  const outside = people.filter((d) => d.status !== "in");
  const r = Math.max(9, Math.min(21, 118 / Math.sqrt(Math.max(inside.length, 1)), (Math.PI * 170) / Math.max(outside.length, 1) - 3));

  const spot = (d: Dot) => {
    const i = inside.indexOf(d);
    if (i >= 0) {
      if (inside.length === 1) return [MID, MID];
      const reach = (RING - r - 8) * Math.sqrt((i + 0.5) / inside.length);
      const turn = i * 2.39996;
      return [MID + reach * Math.cos(turn), MID + reach * Math.sin(turn)];
    }
    const j = outside.indexOf(d);
    const turn = -Math.PI / 2 + ((j + 0.5) / outside.length) * 2 * Math.PI;
    const away = d.status === "silent" ? RING : RING + 34;
    return [MID + away * Math.cos(turn), MID + away * Math.sin(turn)];
  };

  return (
    <svg className="bubble" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${inside.length} at Rosso, ${outside.length} not confirmed there`}>
      <circle className="bubble-ring" cx={MID} cy={MID} r={RING} />
      {people.map((d) => {
        const [x, y] = spot(d);
        return (
          <g key={d.id} className={`dot dot-${d.status}`} style={{ transform: `translate(${x}px, ${y}px)` }}>
            <title>{d.name}</title>
            <circle r={r} />
            <text dy="0.36em" style={{ fontSize: r * 0.78 }}>{initials(d.name)}</text>
          </g>
        );
      })}
    </svg>
  );
}
