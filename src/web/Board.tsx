import type { Board, BoardPerson, Status } from "./api";
import { Bubble } from "./Bubble";
import { Problem, showAgo, showSpan, showTime, useLoad } from "./ui";

const LABEL: Record<Status, string> = {
  in: "At Rosso", out: "Not at Rosso", silent: "Phone went quiet", blocked: "Location off", waiting: "Not set up yet",
};
const ORDER: Status[] = ["blocked", "silent", "in", "out", "waiting"];
const HOUR = 3_600_000;

function explain(p: BoardPerson, now: number): string | null {
  if (p.status === "blocked")
    return p.detail === "mock" ? "A fake-location app is on" : p.detail === "imprecise" ? "Phone shares a rough area only"
      : p.detail === "whileUsing" ? "Location only works while the app is open" : "Location was turned off on the phone";
  if (p.lastAt && (p.status === "silent" || now - p.lastAt > 36 * HOUR)) return `Last heard from ${showAgo(p.lastAt, now)}`;
  return null;
}

export function BoardPage({ goPeople }: { goPeople: (() => void) | null }) {
  const { data, error } = useLoad<Board>("/board", 15_000);
  if (!data) return error ? <Problem>{error}</Problem> : <p className="loading">Loading…</p>;
  if (data.people.length === 0)
    return (
      <div className="empty">
        <h1>Nobody to show yet</h1>
        <p>Add your team, and give each person their code. They appear here once they join.</p>
        {goPeople && <button className="primary" onClick={goPeople}>Add people</button>}
      </div>
    );

  const { now, times } = data;
  const count = (s: Status) => data.people.filter((p) => p.status === s).length;
  const quiet = count("silent");
  const people = [...data.people].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

  // The strip runs 8 to 8, and stretches when someone starts earlier or stays later.
  const all = data.people.flatMap((p) => p.shifts ?? []);
  const lo = times ? Math.min(data.from! + 4 * HOUR, ...all.map((s) => Math.max(s.start, data.from!))) : 0;
  const hi = times ? Math.max(data.from! + 16 * HOUR, ...all.map((s) => Math.min(s.end, data.to!))) : 1;
  const at = (x: number) => `${((Math.min(Math.max(x, lo), hi) - lo) / (hi - lo)) * 100}%`;
  const step = hi - lo > 14 * HOUR ? 4 : 3;
  const ticks = times ? Array.from({ length: 24 }, (_, i) => data.from! + i * step * HOUR).filter((x) => x >= lo && x < hi) : [];

  return (
    <div className="board">
      <Problem>{error && `${error} Showing the last update.`}</Problem>
      <section className="board-bubble">
        <h1><b>{count("in")}</b> of {data.people.length} at Rosso</h1>
        {quiet > 0 && <p className="quiet-count">{quiet === 1 ? "1 phone went quiet, so we can't be sure." : `${quiet} phones went quiet, so we can't be sure.`}</p>}
        <Bubble people={data.people} />
        <p className="hint">Shows who is inside the bubble, not where they are standing.</p>
      </section>
      <section className={times ? "roster with-times" : "roster"}>
        {times && (
          <div className="ticks" aria-hidden="true">
            <div>{ticks.map((x) => <span key={x} style={{ insetInlineStart: at(x) }}>{showTime(x).replace(":00", "")}</span>)}</div>
          </div>
        )}
        <ul>
          {people.map((p) => {
            const total = (p.shifts ?? []).reduce((n, s) => n + Math.min(s.end, data.to ?? s.end) - Math.max(s.start, data.from ?? s.start), 0);
            const why = explain(p, now);
            return (
              <li key={p.id} className="roster-row">
                <div className="who">
                  <span className="name"><strong>{p.name}</strong> <span className={`status status-${p.status}`}>{LABEL[p.status]}</span></span>
                  {(why || p.title) && <small>{why ?? p.title}</small>}
                </div>
                {times && (
                  <div className="strip">
                    {(p.shifts ?? []).map((s) => (
                      <i
                        key={s.start} className={s.open ? "open" : s.reason === "silent" || s.reason === "forgot" ? "cut" : ""}
                        style={{ insetInlineStart: at(s.start), insetInlineEnd: `calc(100% - ${at(s.open && s.tap ? now : s.end)})` }}
                        title={`${showTime(s.start)} – ${s.open ? "now" : showTime(s.end)}`}
                      />
                    ))}
                  </div>
                )}
                {times && (
                  <div className="total">
                    <strong>{total ? showSpan(total) : "–"}</strong>
                    {p.shifts?.[0] && <small>since {showTime(p.shifts[0].start)}</small>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
