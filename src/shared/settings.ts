/** Attendance rules an admin can change in the app, with their safe starting values. */
export const SETTING_FIELDS = {
  graceMin: { start: 10, min: 0, max: 120, unit: "min", label: "Short trips outside", detail: "Coming back within this time does not end the shift. The trip counts as time at work." },
  silenceMin: { start: 60, min: 15, max: 480, unit: "min", label: "Silent phone", detail: "If a phone sends nothing for longer than this, hours stop at its last signal and the shift is marked for review." },
  minStayMin: { start: 3, min: 0, max: 60, unit: "min", label: "Ignore passing by", detail: "Visits shorter than this are not recorded as a shift." },
  heartbeatMin: { start: 5, min: 2, max: 30, unit: "min", label: "How often phones report", detail: "While someone is at work. A longer time saves battery." },
  dayStartHour: { start: 4, min: 0, max: 12, unit: ":00", label: "Work day starts at", detail: "Late shifts that run past midnight stay on the day they began, up to this hour." },
  keepSignalsDays: { start: 90, min: 30, max: 730, unit: "days", label: "Keep raw phone signals", detail: "Older signals are deleted. Shifts and corrections stay." },
} as const;

export type SettingKey = keyof typeof SETTING_FIELDS;
export type Settings = Record<SettingKey, number>;
export const TIME_ZONE = "Africa/Cairo";

export const DEFAULTS = Object.fromEntries(
  Object.entries(SETTING_FIELDS).map(([k, f]) => [k, f.start]),
) as Settings;
