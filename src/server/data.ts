import { effective, type Actor } from "../shared/access";
import { classify, distanceM, type Kind, type Place } from "../shared/geo";
import { DEFAULTS, type SettingKey, type Settings } from "../shared/settings";
import { applyAdjustments, buildShifts, dayEnd, settle, type EndReason, type Shift } from "../shared/shifts";
import type { Env, PersonRow } from "./env";
import { newId } from "./security";

const DAY = 86_400_000;
/** How late a phone may deliver signals it stored while offline. */
export const LATE_LIMIT = 7 * DAY;

export const toActor = (p: PersonRow): Actor => ({
  id: p.id, role: p.role, powers: effective(p.role, JSON.parse(p.powers) as string[]),
});

export async function getSettings(env: Env): Promise<Settings> {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all<{ key: string; value: number }>();
  const s = { ...DEFAULTS };
  for (const r of results) if (r.key in s) s[r.key as SettingKey] = r.value;
  return s;
}

export async function getPlace(env: Env): Promise<Place> {
  return (await env.DB.prepare("SELECT name, lat, lng, radius_m AS radiusM FROM place WHERE id = 1").first<Place>())!;
}

export const audit = (env: Env, actorId: string, action: string, targetId: string | null, detail: object = {}) =>
  env.DB.prepare("INSERT INTO audit (id, at, actor_id, action, target_id, detail) VALUES (?,?,?,?,?,?)")
    .bind(newId(), Date.now(), actorId, action, targetId, JSON.stringify(detail));

export type RawSignal = {
  at: number; kind: Kind; lat?: number; lng?: number; accuracy?: number; battery?: number; detail?: string;
};

/** Stores a batch of phone reports and recalculates only the shifts they can affect. */
export async function recordSignals(
  env: Env, person: PersonRow, raw: RawSignal[], sentAt: number, source: "phone" | "web",
): Promise<void> {
  const now = Date.now();
  const [place, settings] = await Promise.all([getPlace(env), getSettings(env)]);
  // A phone whose clock is wrong is wrong by the same amount on every signal it holds.
  const skew = Math.abs(now - sentAt) > 2 * 60_000 ? now - sentAt : 0;

  const rows = raw.flatMap((s) => {
    const at = Math.min(Math.round(s.at + skew), now);
    if (at < now - LATE_LIMIT) return [];
    let kind = s.kind;
    let detail = s.detail ?? null;
    let distance: number | null = null;
    if (kind === "in") {
      // The phone's word is not enough: "inside" must come with a position that is inside.
      if (s.lat === undefined || s.lng === undefined || s.accuracy === undefined) return [];
      distance = Math.round(distanceM(s.lat, s.lng, place.lat, place.lng));
      kind = classify(distance, s.accuracy, place.radiusM);
      // A tap from the wrong place is refused outright, so it cannot end a shift either.
      if (kind !== "in" && source === "web") return [];
      if (kind !== "in") distance = null;
    } else if (kind === "out" && source === "web") {
      const here = s.lat !== undefined && s.lng !== undefined && s.accuracy !== undefined
        && classify(distanceM(s.lat, s.lng, place.lat, place.lng), s.accuracy, place.radiusM) !== "out";
      detail = here ? null : "away";
    }
    return [{ at, kind, distance, accuracy: kind === "out" ? null : Math.round(s.accuracy ?? 0) || null, battery: s.battery ?? null, detail }];
  });
  if (rows.length === 0) return;

  const latest = rows.reduce((a, b) => (b.at >= a.at ? b : a));
  const earliest = Math.min(...rows.map((r) => r.at));
  await env.DB.batch([
    ...rows.map((r) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO signals (person_id, at, kind, detail, distance_m, accuracy_m, battery, source, received_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ).bind(person.id, r.at, r.kind, r.detail, r.distance, r.accuracy, r.battery, source, now)),
    env.DB.prepare("UPDATE people SET last_kind = ?1, last_detail = ?2, last_at = ?3 WHERE id = ?4 AND (last_at IS NULL OR last_at <= ?3)")
      .bind(latest.kind, latest.detail, latest.at, person.id),
  ]);
  await recalculate(env, person.id, earliest, settings);
}

async function recalculate(env: Env, personId: string, changedAt: number, settings: Settings): Promise<void> {
  // Start from the shift this change can still reach: one it could extend, rejoin or close.
  // Never further back, because the signals behind old shifts are eventually deleted.
  const reach = Math.max(settings.graceMin, settings.silenceMin) * 60_000;
  const from =
    (await env.DB.prepare(
      `SELECT start_at AS s FROM shifts WHERE person_id = ?1 AND start_at <= ?2 AND (open = 1 OR end_at >= ?3)
       ORDER BY start_at DESC LIMIT 1`,
    ).bind(personId, changedAt, changedAt - reach).first<{ s: number }>())?.s ?? changedAt;
  const { results } = await env.DB.prepare("SELECT at, kind, source, detail FROM signals WHERE person_id = ? AND at >= ? ORDER BY at")
    .bind(personId, from).all<{ at: number; kind: Kind; source: string; detail: string | null }>();
  const shifts = buildShifts(
    results.map((r) => ({ at: r.at, kind: r.kind, tap: r.source === "web", away: r.detail === "away" })), settings);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM shifts WHERE person_id = ? AND start_at >= ?").bind(personId, from),
    ...shifts.map((s) =>
      env.DB.prepare("INSERT INTO shifts (person_id, start_at, end_at, open, reason, heard_again_at, tap) VALUES (?,?,?,?,?,?,?)")
        .bind(personId, s.start, s.end, s.open ? 1 : 0, s.reason, s.heardAgainAt, s.tap ? 1 : 0)),
  ]);
}

type AdjustmentRow = {
  id: string; person_id: string; kind: "add" | "remove"; from_at: number; to_at: number;
  reason: string; by_id: string; by_name: string; at: number; batch: string; undone_at: number | null;
};

export type PersonShifts = { shifts: Shift[]; adjustments: AdjustmentRow[] };

/** Final shifts (automatic record plus corrections) touching a period, per person. */
export async function shiftsBetween(env: Env, from: number, to: number, personId?: string): Promise<Map<string, PersonShifts>> {
  const settings = await getSettings(env);
  const now = Date.now();
  // Widen by two days so a correction and the shift it joins are always seen together.
  const lo = from - 2 * DAY;
  const hi = to + 2 * DAY;
  const who = personId ? " AND person_id = ?3" : "";
  const bind = personId ? [lo, hi, personId] : [lo, hi];
  const [s, a] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT * FROM shifts WHERE end_at >= ?1 AND start_at < ?2${who} ORDER BY start_at`).bind(...bind),
    env.DB.prepare(
      `SELECT adjustments.*, people.name AS by_name FROM adjustments JOIN people ON people.id = by_id
       WHERE to_at >= ?1 AND from_at < ?2${who} ORDER BY adjustments.at, adjustments.rowid`,
    ).bind(...bind),
  ]);
  const out = new Map<string, PersonShifts>();
  const slot = (id: string) => out.get(id) ?? out.set(id, { shifts: [], adjustments: [] }).get(id)!;
  for (const r of s!.results)
    slot(r.person_id).shifts.push({
      start: r.start_at, end: r.end_at, open: r.open === 1, reason: r.reason as EndReason,
      heardAgainAt: r.heard_again_at, corrected: false, tap: r.tap === 1,
    });
  for (const r of a!.results as AdjustmentRow[]) slot(r.person_id).adjustments.push(r);
  for (const p of out.values()) {
    p.shifts = applyAdjustments(
      settle(p.shifts, settings, now),
      p.adjustments.filter((x) => !x.undone_at).map((x) => ({ kind: x.kind, from: x.from_at, to: x.to_at })),
    ).filter((x) => x.end > from && x.start < to);
    p.adjustments = p.adjustments.filter((x) => x.to_at > from && x.from_at < to);
  }
  return out;
}

export type Status = "in" | "out" | "silent" | "blocked" | "waiting";

/** Where someone stands right now, in the words the board uses. */
export type OpenShift = { start_at: number; end_at: number; tap: number };
export function statusOf(p: PersonRow, open: OpenShift | undefined, settings: Settings, now: number): Status {
  if (p.last_at === null) return "waiting";
  if (p.last_kind === "blocked") return "blocked";
  if (!open) return "out";
  if (open.tap) return now < dayEnd(open.start_at, settings.dayStartHour) ? "in" : "out";
  // Three missed reports in a row is a phone in trouble, not a slow network.
  return now - open.end_at <= Math.max(3 * settings.heartbeatMin, 15) * 60_000 ? "in" : "silent";
}

/** Nightly: drops raw signals past their keep-by date. Shifts already calculated stay. */
export async function purge(env: Env, now = Date.now()): Promise<void> {
  const cutoff = now - (await getSettings(env)).keepSignalsDays * DAY;
  await env.DB.batch([
    env.DB.prepare("UPDATE shifts SET open = 0, reason = 'silent' WHERE open = 1 AND end_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM signals WHERE at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM attempts WHERE resets_at < ?").bind(now),
    env.DB.prepare("DELETE FROM join_codes WHERE expires_at < ?").bind(now),
  ]);
}
