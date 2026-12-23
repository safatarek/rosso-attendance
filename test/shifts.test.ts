import { describe, expect, it } from "vitest";
import { applyAdjustments, buildShifts, correctionsFor, instantOf, perDay, settle, workDayOf, type Rules, type Signal } from "../src/shared/shifts";
import { classify, distanceM, parsePosition } from "../src/shared/geo";

const R: Rules = { graceMin: 10, silenceMin: 60, minStayMin: 3 };
const TZ = "Africa/Cairo";
const t = (hhmm: string, day = "2026-12-22") => {
  const [h, m] = hhmm.split(":").map(Number);
  return instantOf(day, h! * 60 + m!, TZ);
};
const beats = (from: string, to: string, every = 5): Signal[] => {
  const out: Signal[] = [];
  for (let at = t(from); at <= t(to); at += every * 60_000) out.push({ at, kind: "in" });
  return out;
};
const hours = (ms: number) => ms / 3_600_000;

describe("shifts from signals", () => {
  it("a normal day is one shift from arrival to leaving", () => {
    const [s, ...rest] = buildShifts([...beats("10:00", "18:00"), { at: t("18:03"), kind: "out" }], R);
    expect(rest).toEqual([]);
    expect([s!.start, s!.end, s!.reason]).toEqual([t("10:00"), t("18:03"), "left"]);
  });

  it("gives the same answer when an offline phone uploads everything late and out of order", () => {
    const day: Signal[] = [...beats("10:00", "13:00"), { at: t("13:02"), kind: "out" }, ...beats("14:00", "18:00"), { at: t("18:01"), kind: "out" }];
    const shuffled = [...day].sort((a, b) => ((a.at * 7919) % 1013) - ((b.at * 7919) % 1013));
    expect(shuffled).not.toEqual(day);
    expect(buildShifts(shuffled, R)).toEqual(buildShifts(day, R));
    expect(buildShifts(day, R)).toHaveLength(2);
  });

  it("a short trip does not end the shift, a long one does", () => {
    const trip = (back: string) => [...beats("10:00", "12:00"), { at: t("12:00"), kind: "out" } as Signal, ...beats(back, "15:00")];
    expect(buildShifts(trip("12:10"), R)).toHaveLength(1);
    expect(buildShifts(trip("12:11"), R)).toHaveLength(2);
  });

  it("a phone that dies stops the clock at its last signal, even if it wakes up at home", () => {
    const [s] = buildShifts([...beats("10:00", "12:00"), { at: t("18:30"), kind: "out" }], R);
    expect([s!.end, s!.reason, s!.heardAgainAt]).toEqual([t("12:00"), "silent", t("18:30")]);
  });

  it("a phone that dies and comes back inside leaves an uncounted, flagged gap", () => {
    const s = buildShifts([...beats("10:00", "12:00"), ...beats("14:00", "18:00")], R);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ reason: "silent", heardAgainAt: t("14:00") });
  });

  it("vague fixes neither start, extend nor end a shift", () => {
    expect(buildShifts([{ at: t("10:00"), kind: "unsure" }], R)).toEqual([]);
    const s = buildShifts([...beats("10:00", "12:00"), { at: t("12:30"), kind: "unsure" }], R);
    expect(s[0]!.end).toBe(t("12:00"));
  });

  it("turning location off cannot keep a shift running", () => {
    const s = buildShifts([...beats("10:00", "11:00"), { at: t("11:01"), kind: "blocked" }], R);
    const [x] = settle(s, R, t("17:00"));
    expect([x!.end, x!.open, x!.reason]).toEqual([t("11:00"), false, "silent"]);
  });

  it("an open shift counts up to the last moment the phone confirmed, never past it", () => {
    const [s] = settle(buildShifts(beats("10:00", "11:00"), R), R, t("11:04"));
    expect([s!.open, s!.end]).toEqual([true, t("11:00")]);
  });

  it("driving past is not a shift", () => {
    const s = buildShifts([{ at: t("10:00"), kind: "in" }, { at: t("10:02"), kind: "out" }], R);
    expect(settle(s, R, t("12:00"))).toEqual([]);
  });
});

describe("tapped on the website", () => {
  const tapIn = (at: string) => ({ at: t(at), kind: "in" as const, tap: true });

  it("stays running through hours of silence, then counts to the tap out", () => {
    const s = buildShifts([tapIn("10:00"), { at: t("18:00"), kind: "out", tap: true }], R);
    expect(s).toMatchObject([{ start: t("10:00"), end: t("18:00"), reason: "left" }]);
    expect(settle(buildShifts([tapIn("10:00")], R), R, t("17:00"))).toMatchObject([{ open: true, end: t("10:00") }]);
  });

  it("never tapping out counts nothing and is flagged, even when they tap next morning", () => {
    const nextDay = t("10:00") + 86_400_000;
    const s = buildShifts([tapIn("10:00"), { at: nextDay, kind: "in", tap: true }], R);
    expect(s).toMatchObject([{ start: t("10:00"), end: t("10:00"), reason: "forgot" }, { start: nextDay, open: true }]);
    expect(settle(buildShifts([tapIn("10:00")], R), R, nextDay)).toMatchObject([{ open: false, reason: "forgot" }]);
  });
});

describe("corrections", () => {
  const day = () => settle(buildShifts([...beats("11:00", "18:00"), { at: t("18:00"), kind: "out" }], R), R, t("20:00"));

  it("arrived earlier, left earlier", () => {
    const [s, ...rest] = applyAdjustments(day(), [
      { kind: "add", from: t("09:00"), to: t("11:00") },
      { kind: "remove", from: t("17:00"), to: t("18:00") },
    ]);
    expect(rest).toEqual([]);
    expect([s!.start, s!.end, s!.corrected]).toEqual([t("09:00"), t("17:00"), true]);
  });

  it("counting a silent gap joins the two halves", () => {
    const s = buildShifts([...beats("10:00", "12:00"), ...beats("14:00", "18:00"), { at: t("18:00"), kind: "out" }], R);
    const out = applyAdjustments(s, [{ kind: "add", from: t("12:00"), to: t("14:00") }]);
    expect(out).toHaveLength(1);
    expect(hours(out[0]!.end - out[0]!.start)).toBe(8);
  });

  it("a hole in the middle splits, a whole removal deletes, a later one wins", () => {
    expect(applyAdjustments(day(), [{ kind: "remove", from: t("13:00"), to: t("14:00") }])).toHaveLength(2);
    expect(applyAdjustments(day(), [{ kind: "remove", from: t("11:00"), to: t("18:00") }])).toEqual([]);
    expect(applyAdjustments(day(), [
      { kind: "remove", from: t("11:00"), to: t("18:00") },
      { kind: "add", from: t("12:00"), to: t("13:00") },
    ])).toMatchObject([{ start: t("12:00"), end: t("13:00") }]);
  });

  it("correcting the start of a shift that is still running keeps it running", () => {
    const live = settle(buildShifts(beats("11:00", "12:00"), R), R, t("12:01"));
    expect(applyAdjustments(live, [{ kind: "add", from: t("09:00"), to: t("11:00") }]))
      .toMatchObject([{ start: t("09:00"), end: t("12:00"), open: true }]);
  });
});

describe("editing a shift", () => {
  it("any edit, applied, gives exactly the shift that was typed", () => {
    const was = { start: t("11:00"), end: t("18:00") };
    const base = settle(buildShifts([...beats("11:00", "18:00"), { at: t("18:00"), kind: "out" }], R), R, t("20:00"));
    for (const [a, b] of [["09:00", "17:00"], ["12:00", "19:30"], ["11:00", "18:00"], ["08:00", "10:00"], ["19:00", "20:00"], ["12:00", "13:00"]] as const) {
      const got = applyAdjustments(base, correctionsFor(was, { start: t(a), end: t(b) }));
      expect(got.map((s) => [s.start, s.end])).toEqual([[t(a), t(b)]]);
    }
  });
});

describe("work days in Cairo", () => {
  it("a shift past midnight stays on the day it began", () => {
    const s = buildShifts([...beats("18:00", "23:55"), { at: t("01:30", "2026-12-23"), kind: "in" }], { ...R, silenceMin: 120 });
    expect([...perDay(s, TZ, 4)]).toEqual([["2026-12-22", 7.5 * 3_600_000]]);
  });

  it("splits only at the chosen hour", () => {
    const s = [{ start: t("22:00"), end: t("06:00", "2026-12-23"), open: false, reason: null, heardAgainAt: null, corrected: false }];
    expect([...perDay(s, TZ, 4)].map(([d, ms]) => [d, hours(ms)])).toEqual([["2026-12-22", 6], ["2026-12-23", 2]]);
  });

  it("stays right across both summer-time changes", () => {
    // Egypt moved to UTC+3 on 24 April 2026 and back on 30 October 2026 (night of 29 Oct).
    expect(new Date(instantOf("2026-07-01", 600, TZ)).toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(new Date(instantOf("2026-12-01", 600, TZ)).toISOString()).toBe("2026-12-01T08:00:00.000Z");
    expect(workDayOf(Date.parse("2026-07-01T00:30:00Z"), TZ, 4)).toBe("2026-06-30");
    expect(workDayOf(Date.parse("2026-07-01T01:30:00Z"), TZ, 4)).toBe("2026-07-01");
  });
});

describe("the bubble", () => {
  const rosso = { lat: 29.9714364, lng: 31.4853452 };
  it("measures distance", () => {
    // One thousandth of a degree of latitude is 111.2 m.
    expect(distanceM(rosso.lat, rosso.lng, rosso.lat + 0.001, rosso.lng)).toBeCloseTo(111.2, 0);
  });
  it("needs certainty to say someone left", () => {
    expect(classify(100, 30, 120)).toBe("in");
    expect(classify(140, 30, 120)).toBe("unsure");
    expect(classify(151, 30, 120)).toBe("out");
    expect(classify(50, 2000, 120)).toBe("unsure");
    expect(classify(9000, 2000, 120)).toBe("out");
  });
  it("reads positions from links", () => {
    expect(parsePosition("https://www.google.com/maps/place/ROSSO/@29.9,31.4000,17z/data=!8m2!3d29.9714364!4d31.4853452")).toEqual(rosso);
    expect(parsePosition("https://maps.google.com/?q=29.9714364,31.4853452")).toEqual(rosso);
    expect(parsePosition("29.9714364, 31.4853452")).toEqual(rosso);
    expect(parsePosition("https://maps.google.com/?q=ROSSO+Auto+Service")).toBeNull();
    expect(parsePosition("129.9714, 31.4853")).toBeNull();
  });
});
