export type Role = "owner" | "admin" | "staff";

/**
 * Everything a person can be allowed to do. `staff: false` means the power can only ever
 * belong to an owner or admin: Rosso's rule is that hours are for owners and admins only.
 */
export const POWERS = [
  { key: "board.view", staff: true, label: "See who is at the workshop", detail: "Live list of who is in and who is out. No times or hours." },
  { key: "self.times", staff: true, label: "See their own check-in and check-out times", detail: "Today only, and never a total." },
  { key: "people.manage", staff: true, label: "Add and edit people", detail: "They can only pass on what they are allowed to do themselves." },
  { key: "place.manage", staff: true, label: "Move or resize the workshop bubble", detail: "Changes where everyone counts as being at work." },
  { key: "hours.view", staff: false, label: "See everyone's hours", detail: "Check-in times, check-out times and totals." },
  { key: "hours.edit", staff: false, label: "Correct hours", detail: "Every correction keeps the original record and needs a reason." },
  { key: "settings.manage", staff: false, label: "Change attendance rules", detail: "Short trips, silent phones and when the day starts." },
  { key: "audit.view", staff: false, label: "See the change history", detail: "Who changed what, and when." },
] as const;

export type Power = (typeof POWERS)[number]["key"];
export const ALL_POWERS: Power[] = POWERS.map((p) => p.key);
export const STAFF_POWERS: Power[] = POWERS.filter((p) => p.staff).map((p) => p.key);

export type Actor = { id: string; role: Role; powers: Power[] };

/** What a person can really do, whatever is stored. Owners can do everything. */
export function effective(role: Role, stored: readonly string[]): Power[] {
  if (role === "owner") return ALL_POWERS;
  const allowed = role === "admin" ? ALL_POWERS : STAFF_POWERS;
  return allowed.filter((p) => stored.includes(p));
}

export const can = (a: Actor, p: Power) => a.powers.includes(p);

/**
 * May `actor` edit `target`? Resetting someone's join code lets you become them, so nobody
 * may manage a person who can do more than they can.
 */
export function canManage(actor: Actor, target: Actor): boolean {
  if (!can(actor, "people.manage")) return false;
  if (actor.role === "owner") return true;
  return (
    target.id !== actor.id &&
    target.role === "staff" &&
    target.powers.every((p) => actor.powers.includes(p))
  );
}

/** Returns the reason a set of powers may not be given, or null when it is fine. */
export function whyNotGrant(actor: Actor, role: Role, powers: readonly string[]): string | null {
  if (actor.role !== "owner" && role !== "staff") return "Only an owner can add or change admins and owners.";
  for (const p of powers) {
    if (!ALL_POWERS.includes(p as Power)) return `Unknown permission: ${p}`;
    if (role === "staff" && !STAFF_POWERS.includes(p as Power))
      return "Hours, rules and history are for owners and admins only.";
    if (!actor.powers.includes(p as Power)) return "You can only allow things you are allowed to do yourself.";
  }
  return null;
}
