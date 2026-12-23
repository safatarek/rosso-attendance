import { useMemo, useState } from "react";
import { TIME_ZONE } from "../shared/settings";
import { addDays, correctionsFor, instantOf, type Shift } from "../shared/shifts";
import { api, type HoursPerson } from "./api";
import { isNative } from "./tracker";
import { Field, Problem, Sheet, showDay, showSpan, showTime, showWhen, toField, useAction, useLoad } from "./ui";

type Hours = { from: string; to: string; people: HoursPerson[] };
type Span = "week" | "month";

const todayInCairo = () => toField(Date.now()).slice(0, 10);
/** Weeks run Saturday to Friday, as they do in Egypt. */
const weekStart = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 1) % 7));

function period(span: Span, back: number): { from: string; to: string; label: string } {
  const today = todayInCairo();
  if (span === "week") {
    const from = addDays(weekStart(today), -7 * back);
    const to = addDays(from, 6);
    return { from, to, label: back === 0 ? "This week" : back === 1 ? "Last week" : `${showDay(from)} – ${showDay(to)}` };
  }
  const [y, m] = today.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1 - back, 1));
  const last = new Date(Date.UTC(y, m - back, 0));
  return {
    from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10),
    label: first.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

const needsReview = (p: HoursPerson) => p.shifts.filter((s) => s.reason === "silent" || s.reason === "forgot").length;

export function HoursPage({ canEdit, meId, isOwner }: { canEdit: boolean; meId: string; isOwner: boolean }) {
  const [span, setSpan] = useState<Span>("week");
  const [back, setBack] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const p = useMemo(() => period(span, back), [span, back]);
  const { data, error, reload } = useLoad<Hours>(`/hours?from=${p.from}&to=${p.to}`, 60_000);
  const shown = data && data.from === p.from && data.to === p.to ? data : null;
  const open = shown?.people.find((x) => x.id === openId);
  const most = Math.max(1, ...(shown?.people.map((x) => x.total) ?? []));

  return (
    <div className="page">
      <header className="page-head">
        <h1>Hours</h1>
        <div className="seg" role="group" aria-label="Period">
          {(["week", "month"] as const).map((s) => (
            <button key={s} aria-pressed={span === s} onClick={() => { setSpan(s); setBack(0); }}>{s === "week" ? "Week" : "Month"}</button>
          ))}
        </div>
        <div className="stepper">
          <button aria-label="Earlier" onClick={() => setBack(back + 1)}>←</button>
          <span>{p.label}</span>
          <button aria-label="Later" disabled={back === 0} onClick={() => setBack(back - 1)}>→</button>
        </div>
        {!isNative && shown && <button onClick={() => download(shown)}>Download for Excel</button>}
      </header>
      <Problem>{error}</Problem>
      {!shown ? !error && <p className="loading">Loading…</p> : shown.people.length === 0 ? (
        <div className="empty"><p>No hours in this period.</p></div>
      ) : (
        <ul className="hours">
          {shown.people.map((x) => (
            <li key={x.id}>
              <button className="hours-row" onClick={() => setOpenId(x.id)}>
                <span className="who"><strong>{x.name}</strong><small>{x.title}</small></span>
                <span className="meter"><i style={{ width: `${(x.total / most) * 100}%` }} /></span>
                <span className="days">{Object.keys(x.days).length} {Object.keys(x.days).length === 1 ? "day" : "days"}</span>
                <strong className="sum">{x.total ? showSpan(x.total) : "–"}</strong>
                {needsReview(x) > 0 && <span className="flag">{needsReview(x)} to check</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <PersonHours
          key={open.id} person={open} label={p.label} canEdit={canEdit && (isOwner || open.id !== meId)}
          onClose={() => setOpenId(null)} onChanged={reload}
        />
      )}
    </div>
  );
}

type Draft = { was: Shift | null; start: string; end: string };

function PersonHours({ person, label, canEdit, onClose, onChanged }: {
  person: HoursPerson; label: string; canEdit: boolean; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { busy, error, run } = useAction();
  const days = [...new Set(person.shifts.map((s) => s.day))].sort().reverse();
  const edit = (s: Shift, end = s.end) => setDraft({ was: s, start: toField(s.start), end: toField(end) });
  const blank = () => {
    const d = todayInCairo();
    setDraft({ was: null, start: `${d}T10:00`, end: toField(Math.min(Date.now(), instantOf(d, 18 * 60, TIME_ZONE))) });
  };

  if (draft)
    return <EditShift person={person} draft={draft} onClose={() => setDraft(null)} onSaved={async () => { await onChanged(); setDraft(null); }} />;
  return (
    <Sheet title={person.name} onClose={onClose}>
      <p className="sheet-sum"><strong>{person.total ? showSpan(person.total) : "No hours"}</strong> {label}</p>
      {days.map((d) => (
        <section key={d} className="day">
          <h3>{showDay(d)} <span>{showSpan(person.days[d] ?? 0)}</span></h3>
          {person.shifts.filter((s) => s.day === d).map((s) => (
            <div key={s.start} className="shift">
              <p>
                {showTime(s.start)} – {s.open && person.here ? "now" : showTime(s.end)}
                {s.open && !person.here && " (no signal since)"}
                {s.reason === "forgot" && " (no leaving time)"}
                {s.corrected && <span className="tag">Corrected</span>}
              </p>
              {canEdit && <button className="quiet" onClick={() => edit(s)}>Edit</button>}
              {s.reason === "forgot" && (
                <div className="gap">
                  <p>
                    {s.heardAgainAt
                      ? `Tapped "leaving" at ${showTime(s.heardAgainAt)}, but their phone didn't show them at Rosso. Nothing is counted until you confirm it.`
                      : "Didn't tap \"leaving\". Nothing is counted until you add the time."}
                  </p>
                  {canEdit && s.heardAgainAt && s.heardAgainAt - s.end < 16 * 3_600_000 && (
                    <button onClick={() => edit(s, s.heardAgainAt!)}>Count up to {showTime(s.heardAgainAt)}</button>
                  )}
                </div>
              )}
              {s.reason === "silent" && (
                <div className="gap">
                  <p>
                    The phone went quiet at {showTime(s.end)}
                    {s.heardAgainAt ? ` and was next heard from at ${showTime(s.heardAgainAt)}. That time is not counted.` : ". Nothing has been counted since."}
                  </p>
                  {canEdit && s.heardAgainAt && s.heardAgainAt - s.end < 16 * 3_600_000 && (
                    <button onClick={() => edit(s, s.heardAgainAt!)}>Count up to {showTime(s.heardAgainAt)}</button>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      ))}
      {canEdit && <button onClick={blank}>Add a missing shift</button>}
      {person.corrections.length > 0 && (
        <section className="day">
          <h3>Corrections</h3>
          {person.corrections.map((c) => (
            <div key={c.batch} className={c.undone ? "shift undone" : "shift"}>
              <p>
                {c.parts.map((x) => `${x.kind === "add" ? "Added" : "Removed"} ${showWhen(x.from)} – ${showTime(x.to)}`).join("; ")}
                <small>“{c.reason}” – {c.by}, {showWhen(c.at)}{c.undone && " (undone)"}</small>
              </p>
              {canEdit && !c.undone && (
                <button className="quiet" disabled={busy} onClick={() => run(async () => { await api("POST", `/corrections/${c.batch}/undo`); await onChanged(); })}>Undo</button>
              )}
            </div>
          ))}
        </section>
      )}
      <Problem>{error}</Problem>
    </Sheet>
  );
}

const readField = (v: string) => instantOf(v.slice(0, 10), Number(v.slice(11, 13)) * 60 + Number(v.slice(14, 16)), TIME_ZONE);

function EditShift({ person, draft, onClose, onSaved }: { person: HoursPerson; draft: Draft; onClose: () => void; onSaved: () => Promise<void> }) {
  const { was } = draft;
  const [start, setStart] = useState(draft.start);
  const [end, setEnd] = useState(draft.end);
  const [reason, setReason] = useState("");
  const { busy, error, run, setError } = useAction();

  const save = (remove = false) =>
    run(async () => {
      if (reason.trim().length < 3) return setError("Write a short reason. It stays with the record.");
      // A field shows whole minutes, so an untouched one keeps its exact second.
      const next = {
        start: was && start === toField(was.start) ? was.start : readField(start),
        end: was && (was.open || end === toField(was.end)) ? was.end : readField(end),
      };
      if (!remove && !(next.end > next.start)) return setError("The end must be after the start.");
      const parts = remove ? [{ kind: "remove" as const, from: was!.start, to: was!.end }]
        : was ? correctionsFor(was, next) : [{ kind: "add" as const, from: next.start, to: next.end }];
      if (parts.length === 0) return setError("Nothing has changed yet.");
      await api("POST", "/corrections", { personId: person.id, reason, parts });
      await onSaved();
    });

  return (
    <Sheet title={was ? `Edit ${person.name}'s shift` : `Add a shift for ${person.name}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="pair">
          <Field label="Arrived"><input type="datetime-local" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          {was?.open
            ? <Field label="Left"><input value="Still at Rosso" disabled readOnly /></Field>
            : <Field label="Left"><input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} /></Field>}
        </div>
        <Field label="Reason" hint="The original record is kept. Your name and reason are saved with the change.">
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Phone battery died" />
        </Field>
        <Problem>{error}</Problem>
        <div className="actions">
          <button className="primary" disabled={busy}>Save correction</button>
          {was && was.end > was.start && <button type="button" className="danger" disabled={busy} onClick={() => void save(true)}>Remove this shift</button>}
        </div>
      </form>
    </Sheet>
  );
}

function download(h: Hours) {
  // A leading = + - @ would run as a formula when Excel opens the file.
  const cell = (v: string | number) => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
  const rows: (string | number)[][] = [["Name", "Job", "Work day", "Arrived", "Left", "Hours", "Note"]];
  for (const p of h.people)
    for (const s of p.shifts)
      rows.push([
        p.name, p.title, s.day, toField(s.start).replace("T", " "), s.open && p.here ? "still at work" : toField(s.end).replace("T", " "),
        ((s.end - s.start) / 3_600_000).toFixed(2),
        [s.corrected && "corrected", (s.reason === "silent" || (s.open && !p.here)) && "phone went quiet", s.reason === "forgot" && "no leaving time"].filter(Boolean).join(", "),
      ]);
  const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `rosso-hours-${h.from}-to-${h.to}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
