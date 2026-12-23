import type { Kind } from "./geo";
import { TIME_ZONE } from "./settings";

const MIN = 60_000;

/** `tap`: someone pressed a button on the website. `away`: they pressed "leaving" somewhere else. */
export type Signal = { at: number; kind: Kind; tap?: boolean; away?: boolean };
export type Rules = { graceMin: number; silenceMin: number; minStayMin: number; dayStartHour?: number };
export type EndReason = "left" | "silent" | "forgot" | "corrected" | null;

export type Shift = {
  start: number;
  /** For an open shift: the last moment the phone was confirmed inside. */
  end: number;
  open: boolean;
  reason: EndReason;
  /** When a silent phone was next heard from. The time between end and this is not counted. */
  heardAgainAt: number | null;
  corrected: boolean;
  tap?: boolean;
};

/** When the work day that `at` belongs to is over. */
export const dayEnd = (at: number, dayStartHour = 4) =>
  instantOf(addDays(workDayOf(at, TIME_ZONE, dayStartHour), 1), dayStartHour * 60, TIME_ZONE);

export type Adjustment = { kind: "add" | "remove"; from: number; to: number };

/**
 * Turns the signal log into shifts. Pure and order-independent, so a phone that was
 * offline all day and uploads at night gives the same answer as one that was online.
 */
export function buildShifts(signals: Signal[], rules: Rules): Shift[] {
  const silence = rules.silenceMin * MIN;
  const grace = rules.graceMin * MIN;
  const done: Shift[] = [];
  let cur: Shift | null = null;

  const close = (s: Shift, reason: EndReason, heardAgainAt: number | null = null) => {
    done.push({ ...s, open: false, reason, heardAgainAt });
    cur = null;
  };
  const start = (at: number, tap = false): Shift => ({
    start: at, end: at, open: true, reason: null, heardAgainAt: null, corrected: false, ...(tap ? { tap } : {}),
  });

  const order = { in: 0, unsure: 1, blocked: 1, out: 2 };
  const sorted = [...signals].sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);

  for (const s of sorted) {
    // Tapped in and never tapped out: nobody knows when they left, so no hours are invented.
    if (cur && (cur as Shift).tap && s.at >= dayEnd((cur as Shift).start, rules.dayStartHour)) close(cur, "forgot");
    if (s.kind === "in") {
      if (cur) {
        const c: Shift = cur;
        if (c.tap) continue;
        if (s.at - c.end <= silence) c.end = s.at;
        else {
          close(c, "silent", s.at);
          cur = start(s.at);
        }
        continue;
      }
      const last = done.at(-1);
      if (last && last.reason === "left" && s.at - last.end <= grace) {
        done.pop();
        cur = { ...last, end: s.at, open: true, reason: null };
      } else cur = start(s.at, s.tap);
    } else if (s.kind === "out" && cur) {
      const c: Shift = cur;
      // A "leaving" tap from somewhere else does not say when they left. A manager decides.
      if (c.tap && s.away) close(c, "forgot", s.at);
      else if (c.tap || s.at - c.end <= silence) close({ ...c, end: s.at }, "left");
      else close(c, "silent", s.at);
    }
  }
  if (cur) done.push(cur);
  return done;
}

/**
 * Closes an unfinished shift whose phone has been silent too long. Until then it counts only up to
 * the last moment the phone confirmed, so hours never include time nobody can vouch for.
 */
export function settle(shifts: Shift[], rules: Rules, now: number): Shift[] {
  return shifts
    .map((s): Shift => {
      if (!s.open) return s;
      if (s.tap) return now < dayEnd(s.start, rules.dayStartHour) ? s : { ...s, open: false, reason: "forgot" };
      if (now - s.end <= rules.silenceMin * MIN) return s;
      return { ...s, open: false, reason: "silent" };
    })
    .filter((s) => s.open || s.reason === "silent" || s.reason === "forgot" || s.end - s.start >= rules.minStayMin * MIN);
}

/** Lays an owner's or admin's corrections over the automatic record, oldest first. */
export function applyAdjustments(shifts: Shift[], adjustments: Adjustment[]): Shift[] {
  let out = [...shifts].sort((a, b) => a.start - b.start);
  for (const a of adjustments) {
    if (a.to <= a.from) continue;
    if (a.kind === "add") {
      const touches = (s: Shift) => s.start <= a.to + MIN && s.end >= a.from - MIN;
      const hit = out.filter(touches);
      const last = hit.at(-1);
      const end = Math.max(a.to, ...hit.map((s) => s.end));
      const keepsTail = last !== undefined && last.end >= a.to;
      out = out.filter((s) => !touches(s));
      out.push({
        start: Math.min(a.from, ...hit.map((s) => s.start)),
        end,
        open: keepsTail ? last.open : false,
        reason: keepsTail ? last.reason : "corrected",
        heardAgainAt: keepsTail ? last.heardAgainAt : null,
        corrected: true,
      });
    } else {
      out = out.flatMap((s) => {
        if (s.end <= a.from || s.start >= a.to) return [s];
        const parts: Shift[] = [];
        if (s.start < a.from)
          parts.push({ ...s, end: a.from, open: false, reason: "corrected", heardAgainAt: null, corrected: true });
        if (s.end > a.to) parts.push({ ...s, start: a.to, corrected: true });
        return parts;
      });
    }
    out.sort((x, y) => x.start - y.start);
  }
  return out;
}

// Clocks only ever change on a quarter hour, so one lookup serves the whole quarter. A month of
// hours for the team asks thousands of times, and the lookup is slow.
const QUARTER = 15 * MIN;
const formats = new Map<string, Intl.DateTimeFormat>();
const offsets = new Map<string, number>();

/** Minutes east of UTC for a zone at an instant. Handles Egypt's summer time. */
function offsetMin(tz: string, instant: number): number {
  const at = Math.floor(instant / QUARTER) * QUARTER;
  const key = `${tz} ${at}`;
  const known = offsets.get(key);
  if (known !== undefined) return known;
  if (offsets.size > 20_000) offsets.clear();
  const offset = lookUpOffset(tz, at);
  offsets.set(key, offset);
  return offset;
}

function lookUpOffset(tz: string, at: number): number {
  const format = formats.get(tz) ?? new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  formats.set(tz, format);
  const parts = format.formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / MIN);
}

/** The instant a wall clock in `tz` shows `day` (YYYY-MM-DD) at `minutes` past midnight. */
export function instantOf(day: string, minutes: number, tz: string): number {
  const wall = Date.parse(`${day}T00:00:00Z`) + minutes * MIN;
  let guess = wall - offsetMin(tz, wall) * MIN;
  guess = wall - offsetMin(tz, guess) * MIN;
  return guess;
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Which work day an instant belongs to, when the day turns over at `dayStartHour`. */
export function workDayOf(at: number, tz: string, dayStartHour: number): string {
  const day = new Date(at + offsetMin(tz, at) * MIN).toISOString().slice(0, 10);
  return at < instantOf(day, dayStartHour * 60, tz) ? addDays(day, -1) : day;
}

/** Milliseconds present on each work day, splitting shifts that cross the turn of the day. */
export function perDay(shifts: Shift[], tz: string, dayStartHour: number): Map<string, number> {
  const totals = new Map<string, number>();
  for (const s of shifts) {
    let from = s.start;
    while (from < s.end) {
      const day = workDayOf(from, tz, dayStartHour);
      const to = Math.min(s.end, instantOf(addDays(day, 1), dayStartHour * 60, tz));
      totals.set(day, (totals.get(day) ?? 0) + (to - from));
      from = to;
    }
  }
  return totals;
}

/** The corrections that turn one shift into another, touching only the time that differs. */
export function correctionsFor(was: { start: number; end: number }, now: { start: number; end: number }): Adjustment[] {
  const real = (parts: Adjustment[]) => parts.filter((p) => p.to > p.from); // a shift can be empty
  if (now.end <= was.start || now.start >= was.end)
    return real([{ kind: "remove", from: was.start, to: was.end }, { kind: "add", from: now.start, to: now.end }]);
  const parts: Adjustment[] = [];
  if (now.start < was.start) parts.push({ kind: "add", from: now.start, to: was.start });
  if (now.start > was.start) parts.push({ kind: "remove", from: was.start, to: now.start });
  if (now.end > was.end) parts.push({ kind: "add", from: was.end, to: now.end });
  if (now.end < was.end) parts.push({ kind: "remove", from: now.end, to: was.end });
  return real(parts);
}
