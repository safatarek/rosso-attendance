import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { can, canManage, effective, whyNotGrant, type Power, type Role } from "../shared/access";
import { parsePosition, type Kind } from "../shared/geo";
import { SETTING_FIELDS, TIME_ZONE, type SettingKey } from "../shared/settings";
import { addDays, instantOf, perDay, workDayOf } from "../shared/shifts";
import {
  audit, getPlace, getSettings, purge, recordSignals, shiftsBetween, statusOf, toActor, type OpenShift, type RawSignal,
} from "./data";
import type { App, Env, PersonRow } from "./env";
import {
  allowTry, checkPassword, cleanCode, clearTries, hashPassword, ipOf, newCode, newId, newToken, same, sha256,
} from "./security";

const COOKIE = "rosso";
const COOKIE_AGE = 400 * 86_400; // the longest browsers allow; renewed on use
const CODE_LIFE = 7 * 86_400_000;

const app = new Hono<App>().basePath("/api");
type C = Context<App>;

const stop = (status: 400 | 401 | 403 | 404 | 409 | 429, message: string): never => {
  throw new HTTPException(status, { message });
};

app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  console.error(e);
  return c.json({ error: "Something went wrong on the server. Try again." }, 500);
});
app.notFound((c) => c.json({ error: "Not found" }, 404));

// The installed app runs from its own local origin and signs in with a token, never a cookie.
app.use("*", cors({
  origin: (o) => (o === "capacitor://localhost" || o === "https://localhost" ? o : null),
  allowHeaders: ["authorization", "content-type", "x-rosso"],
  maxAge: 86_400,
}));
app.use("*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
});

/* ---------- reading requests ---------- */

async function body(c: C): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : stop(400, "The request was empty.");
}
function text(v: unknown, label: string, max = 80, min = 1): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) stop(400, min > 1 ? `${label} needs at least ${min} characters.` : `${label} is missing.`);
  if (s.length > max) stop(400, `${label} is too long.`);
  return s;
}
const optional = (v: unknown, label: string, max = 80) => (v === undefined || v === null || v === "" ? "" : text(v, label, max));
function num(v: unknown, label: string, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : stop(400, `${label} must be between ${min} and ${max}.`);
}
const username = (v: unknown) => text(v, "Phone or email", 120, 3).toLowerCase().replace(/\s+/g, "");
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : stop(400, "That date is not valid."));

/* ---------- signing in ---------- */

async function startLogin(c: C, person: PersonRow, native: boolean, device: string) {
  const token = newToken();
  const hash = await sha256(token);
  const now = Date.now();
  const kind = native ? "phone" : "web";
  await c.env.DB.batch([
    // One tracking phone per person: joining on a new one signs the old one out.
    ...(native ? [c.env.DB.prepare("DELETE FROM logins WHERE person_id = ? AND kind = 'phone'").bind(person.id)] : []),
    c.env.DB.prepare("INSERT INTO logins (hash, person_id, kind, device, created_at, used_at) VALUES (?,?,?,?,?,?)")
      .bind(hash, person.id, kind, device, now, now),
    audit(c.env, person.id, native ? "phone.joined" : "web.signed_in", person.id, { device }),
  ]);
  if (native) return c.json({ token });
  putCookie(c, token);
  return c.json({ ok: true });
}
function putCookie(c: C, token: string) {
  setCookie(c, COOKIE, token, {
    httpOnly: true, sameSite: "Strict", path: "/api", maxAge: COOKIE_AGE,
    secure: new URL(c.req.url).protocol === "https:",
  });
}
const client = (b: Record<string, unknown>) => ({ native: b.native === true, device: optional(b.device, "Device", 120) });

app.get("/setup", async (c) => {
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM people").first<{ n: number }>();
  return c.json({ needed: n!.n === 0 });
});

app.post("/setup", async (c) => {
  if (!(await allowTry(c.env, `setup:${ipOf(c)}`, 10, 15))) stop(429, "Too many tries. Wait 15 minutes.");
  const b = await body(c);
  if (!c.env.SETUP_KEY || !(await same(text(b.setupKey, "Setup key", 200), c.env.SETUP_KEY))) stop(403, "That setup key is not right.");
  const id = newId();
  const made = await c.env.DB.prepare(
    `INSERT INTO people (id, name, role, tracked, lang, username, password, created_at)
     SELECT ?,?,'owner',0,'en',?,?,? WHERE NOT EXISTS (SELECT 1 FROM people)`,
  ).bind(id, text(b.name, "Name"), username(b.username), await hashPassword(text(b.password, "Password", 200, 10)), Date.now()).run();
  if (made.meta.changes === 0) stop(409, "Setup is already done. Sign in instead.");
  const person = (await c.env.DB.prepare("SELECT * FROM people WHERE id = ?").bind(id).first<PersonRow>())!;
  return startLogin(c, person, false, "");
});

app.post("/login", async (c) => {
  const b = await body(c);
  const user = username(b.username);
  const okIp = await allowTry(c.env, `login-ip:${ipOf(c)}`, 30, 15);
  const okUser = await allowTry(c.env, `login:${user}`, 10, 15);
  if (!okIp || !okUser) stop(429, "Too many tries. Wait 15 minutes, then try again.");
  const p = await c.env.DB.prepare("SELECT * FROM people WHERE username = ? AND active = 1").bind(user).first<PersonRow>();
  if (!(await checkPassword(text(b.password, "Password", 200), p?.password ?? null))) stop(401, "That phone or email and password don't match.");
  await clearTries(c.env, `login:${user}`);
  const { native, device } = client(b);
  return startLogin(c, p!, native, device);
});

app.post("/join", async (c) => {
  if (!(await allowTry(c.env, `join:${ipOf(c)}`, 20, 15))) stop(429, "Too many tries. Wait 15 minutes, then try again.");
  const b = await body(c);
  const hash = await sha256(cleanCode(text(b.code, "Code", 20)));
  // Deleting and reading in one step means a code can only ever be used once.
  const used = await c.env.DB.prepare("DELETE FROM join_codes WHERE hash = ? AND expires_at > ? RETURNING person_id")
    .bind(hash, Date.now()).first<{ person_id: string }>();
  const p = used && (await c.env.DB.prepare("SELECT * FROM people WHERE id = ? AND active = 1").bind(used.person_id).first<PersonRow>());
  if (!p) stop(401, "That code is wrong or already used. Ask your manager for a new one.");
  const { native, device } = client(b);
  return startLogin(c, p!, native, device);
});

/* ---------- everything below needs a signed-in person ---------- */

app.use("*", async (c, next) => {
  const bearer = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const cookie = bearer ? undefined : getCookie(c, COOKIE);
  const token = bearer ?? cookie;
  if (!token) stop(401, "Sign in first.");
  // Another website can make a browser send our cookie, but it cannot add this header.
  if (cookie && c.req.method !== "GET" && c.req.header("x-rosso") !== "1") stop(403, "Request refused.");
  const hash = await sha256(token!);
  const row = await c.env.DB.prepare(
    "SELECT people.*, logins.kind AS login_kind, logins.used_at FROM logins JOIN people ON people.id = person_id WHERE hash = ? AND active = 1",
  ).bind(hash).first<PersonRow & { login_kind: "phone" | "web"; used_at: number }>();
  if (!row) stop(401, "You have been signed out. Sign in again.");
  const now = Date.now();
  if (now - row!.used_at > 86_400_000) {
    c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE logins SET used_at = ? WHERE hash = ?").bind(now, hash).run());
    if (cookie) putCookie(c, cookie);
  }
  c.set("person", row!);
  c.set("actor", toActor(row!));
  c.set("login", { hash, kind: row!.login_kind });
  await next();
});

const need = (c: C, p: Power) => {
  if (!can(c.get("actor"), p)) stop(403, "You don't have access to this.");
};

app.post("/logout", async (c) => {
  await c.env.DB.prepare("DELETE FROM logins WHERE hash = ?").bind(c.get("login").hash).run();
  deleteCookie(c, COOKIE, { path: "/api" });
  return c.json({ ok: true });
});

const openShift = (env: Env, id: string) =>
  env.DB.prepare("SELECT start_at, end_at, tap FROM shifts WHERE person_id = ? AND open = 1").bind(id).first<OpenShift>();

app.get("/me", async (c) => {
  const p = c.get("person");
  const a = c.get("actor");
  const now = Date.now();
  const [place, settings, open] = await Promise.all([getPlace(c.env), getSettings(c.env), openShift(c.env, p.id)]);
  const status = p.tracked ? statusOf(p, open ?? undefined, settings, now) : null;
  let today: { start: number; end: number | null }[] | null = null;
  if (p.tracked && can(a, "self.times")) {
    const d = workDayOf(now, TIME_ZONE, settings.dayStartHour);
    const from = instantOf(d, settings.dayStartHour * 60, TIME_ZONE);
    const mine = (await shiftsBetween(c.env, from, from + 86_400_000, p.id)).get(p.id);
    // "Now" only while the phone confirms it. Otherwise the last time it did.
    today = (mine?.shifts ?? []).map((s) => ({ start: s.start, end: s.open && status === "in" ? null : s.end }));
  }
  return c.json({
    id: p.id, name: p.name, role: p.role, powers: a.powers, lang: p.lang, tracked: p.tracked === 1,
    consented: p.consent_at !== null, hasPassword: p.password !== null, username: p.username,
    device: c.get("login").kind,
    status, today, place, heartbeatMin: settings.heartbeatMin,
  });
});

app.post("/me", async (c) => {
  const p = c.get("person");
  const b = await body(c);
  if (b.consent === true)
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE people SET consent_at = COALESCE(consent_at, ?) WHERE id = ?").bind(Date.now(), p.id),
      audit(c.env, p.id, "consent.given", p.id),
    ]);
  if (b.lang === "ar" || b.lang === "en") await c.env.DB.prepare("UPDATE people SET lang = ? WHERE id = ?").bind(b.lang, p.id).run();
  if (b.password !== undefined) {
    if (p.password && !(await allowTry(c.env, `pw:${p.id}`, 10, 15))) stop(429, "Too many tries. Wait 15 minutes.");
    if (p.password && !(await checkPassword(text(b.current, "Current password", 200), p.password))) stop(403, "Your current password is not right.");
    const user = p.username ?? username(b.username);
    const taken = await c.env.DB.prepare("SELECT 1 FROM people WHERE username = ? AND id <> ?").bind(user, p.id).first();
    if (taken) stop(409, "Someone else already signs in with that phone or email.");
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE people SET username = ?, password = ? WHERE id = ?")
        .bind(user, await hashPassword(text(b.password, "Password", 200, 10)), p.id),
      // A changed password signs every other browser out.
      c.env.DB.prepare("DELETE FROM logins WHERE person_id = ? AND kind = 'web' AND hash <> ?").bind(p.id, c.get("login").hash),
      audit(c.env, p.id, "password.changed", p.id),
    ]);
  }
  return c.json({ ok: true });
});

const KINDS = new Set(["in", "out", "unsure", "blocked"]);
app.post("/signals", async (c) => {
  const p = c.get("person");
  if (!p.tracked) stop(403, "This person is not tracked.");
  if (!p.consent_at) stop(403, "Location has not been agreed to yet.");
  const source = c.get("login").kind;
  if (source === "web" && (await c.env.DB.prepare("SELECT 1 FROM logins WHERE person_id = ? AND kind = 'phone'").bind(p.id).first()))
    stop(409, "Your phone app is already recording your attendance.");
  const b = await body(c);
  if (!Array.isArray(b.signals) || b.signals.length > 500) stop(400, "Send up to 500 signals at a time.");
  const signals = (b.signals as unknown[]).map((x): RawSignal => {
    const s = (x ?? {}) as Record<string, unknown>;
    if (!KINDS.has(s.kind as string)) stop(400, "Unknown signal.");
    const maybe = (v: unknown, label: string, min: number, max: number) => (v === undefined || v === null ? undefined : num(v, label, min, max));
    return {
      at: num(s.at, "Time", 1e12, 1e13), kind: s.kind as Kind,
      lat: maybe(s.lat, "Latitude", -90, 90), lng: maybe(s.lng, "Longitude", -180, 180),
      accuracy: maybe(s.accuracy, "Accuracy", 0, 1e7), battery: maybe(s.battery, "Battery", 0, 100),
      detail: optional(s.detail, "Detail", 40) || undefined,
    };
  });
  await recordSignals(c.env, p, signals, num(b.sentAt, "Time", 1e12, 1e13), source);
  const [place, settings] = await Promise.all([getPlace(c.env), getSettings(c.env)]);
  return c.json({ place, heartbeatMin: settings.heartbeatMin });
});

/* ---------- board and hours ---------- */

app.get("/board", async (c) => {
  need(c, "board.view");
  const now = Date.now();
  const times = can(c.get("actor"), "hours.view");
  const [settings, people, open, place] = await Promise.all([
    getSettings(c.env),
    c.env.DB.prepare("SELECT * FROM people WHERE active = 1 AND tracked = 1 ORDER BY name COLLATE NOCASE").all<PersonRow>(),
    c.env.DB.prepare("SELECT person_id, start_at, end_at, tap FROM shifts WHERE open = 1").all<OpenShift & { person_id: string }>(),
    getPlace(c.env),
  ]);
  const openBy = new Map(open.results.map((o) => [o.person_id, o]));
  const today = workDayOf(now, TIME_ZONE, settings.dayStartHour);
  const from = instantOf(today, settings.dayStartHour * 60, TIME_ZONE);
  const to = instantOf(addDays(today, 1), settings.dayStartHour * 60, TIME_ZONE);
  const shifts = times ? await shiftsBetween(c.env, from, to) : null;
  return c.json({
    place, now, times, ...(times ? { from, to } : {}),
    people: people.results.map((p) => ({
      id: p.id, name: p.name, title: p.title,
      status: statusOf(p, openBy.get(p.id), settings, now),
      detail: p.last_detail,
      // When they came, left or were last heard from is hours data, so it needs hours access.
      ...(times ? { lastAt: p.last_at, shifts: shifts!.get(p.id)?.shifts ?? [] } : {}),
    })),
  });
});

app.get("/hours", async (c) => {
  need(c, "hours.view");
  const from = day(c.req.query("from"));
  const to = day(c.req.query("to"));
  if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 92) stop(400, "Choose a period of up to three months.");
  const s = await getSettings(c.env);
  const lo = instantOf(from, s.dayStartHour * 60, TIME_ZONE);
  const hi = instantOf(addDays(to, 1), s.dayStartHour * 60, TIME_ZONE);
  const [people, by] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM people WHERE tracked = 1 OR id IN (SELECT person_id FROM shifts) ORDER BY name COLLATE NOCASE").all<PersonRow>(),
    shiftsBetween(c.env, lo, hi),
  ]);
  return c.json({
    from, to,
    people: people.results
      .filter((p) => p.active || by.get(p.id)?.shifts.length)
      .map((p) => {
        const x = by.get(p.id) ?? { shifts: [], adjustments: [] };
        const clipped = x.shifts.map((q) => ({ ...q, start: Math.max(q.start, lo), end: Math.min(q.end, hi) }));
        const days = Object.fromEntries(perDay(clipped, TIME_ZONE, s.dayStartHour));
        const running = x.shifts.find((q) => q.open);
        return {
          id: p.id, name: p.name, title: p.title, days,
          // An unfinished shift whose phone is quiet or has location off is not "until now".
          here: running !== undefined && statusOf(p, { start_at: running.start, end_at: running.end, tap: running.tap ? 1 : 0 }, s, Date.now()) === "in",
          total: Object.values(days).reduce((a, b) => a + b, 0),
          shifts: x.shifts.map((q) => ({ ...q, day: workDayOf(Math.max(q.start, lo), TIME_ZONE, s.dayStartHour) })),
          corrections: groupCorrections(x.adjustments),
        };
      }),
  });
});

type Adj = Awaited<ReturnType<typeof shiftsBetween>> extends Map<string, infer V> ? V extends { adjustments: (infer A)[] } ? A : never : never;
function groupCorrections(rows: Adj[]) {
  const by = new Map<string, { batch: string; by: string; at: number; reason: string; undone: boolean; parts: { kind: string; from: number; to: number }[] }>();
  for (const r of rows) {
    const g = by.get(r.batch) ?? { batch: r.batch, by: r.by_name, at: r.at, reason: r.reason, undone: r.undone_at !== null, parts: [] };
    g.parts.push({ kind: r.kind, from: r.from_at, to: r.to_at });
    by.set(r.batch, g);
  }
  return [...by.values()];
}

app.post("/corrections", async (c) => {
  need(c, "hours.edit");
  const actor = c.get("actor");
  const b = await body(c);
  const personId = text(b.personId, "Person", 60);
  if (personId === actor.id && actor.role !== "owner") stop(403, "Ask someone else to correct your own hours.");
  if (!(await c.env.DB.prepare("SELECT 1 FROM people WHERE id = ?").bind(personId).first())) stop(404, "That person was not found.");
  const reason = text(b.reason, "Reason", 200, 3);
  if (!Array.isArray(b.parts) || b.parts.length === 0 || b.parts.length > 4) stop(400, "Nothing to correct.");
  const now = Date.now();
  const batch = newId();
  const parts = (b.parts as Record<string, unknown>[]).map((p) => {
    const kind = p.kind === "add" || p.kind === "remove" ? p.kind : stop(400, "Unknown correction.");
    const from = num(p.from, "Start", 1.6e12, now + 60_000);
    const to = num(p.to, "End", 1.6e12, now + 60_000);
    if (to <= from) stop(400, "The end must be after the start.");
    if (to - from > 24 * 3_600_000) stop(400, "One correction can cover up to 24 hours.");
    return { kind, from, to };
  });
  await c.env.DB.batch([
    ...parts.map((p) =>
      c.env.DB.prepare("INSERT INTO adjustments (id, person_id, kind, from_at, to_at, reason, by_id, at, batch) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(newId(), personId, p.kind, p.from, p.to, reason, actor.id, now, batch)),
    audit(c.env, actor.id, "hours.corrected", personId, { reason, parts }),
  ]);
  return c.json({ ok: true });
});

app.post("/corrections/:batch/undo", async (c) => {
  need(c, "hours.edit");
  const actor = c.get("actor");
  const batch = c.req.param("batch");
  const row = await c.env.DB.prepare("SELECT person_id FROM adjustments WHERE batch = ? AND undone_at IS NULL").bind(batch).first<{ person_id: string }>();
  if (!row) return stop(404, "That correction was already undone.");
  if (row.person_id === actor.id && actor.role !== "owner") stop(403, "Ask someone else to correct your own hours.");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE adjustments SET undone_by = ?, undone_at = ? WHERE batch = ?").bind(actor.id, Date.now(), batch),
    audit(c.env, actor.id, "hours.correction_undone", row.person_id),
  ]);
  return c.json({ ok: true });
});

/* ---------- people ---------- */

app.get("/people", async (c) => {
  need(c, "people.manage");
  const a = c.get("actor");
  const { results } = await c.env.DB.prepare(
    `SELECT people.*, (SELECT device FROM logins WHERE person_id = people.id AND kind = 'phone') AS phone_device,
            (SELECT MAX(expires_at) FROM join_codes WHERE person_id = people.id) AS code_expires
     FROM people ORDER BY active DESC, name COLLATE NOCASE`,
  ).all<PersonRow & { phone_device: string | null; code_expires: number | null }>();
  return c.json({
    people: results.map((p) => {
      const t = toActor(p);
      return {
        id: p.id, name: p.name, title: p.title, phone: p.phone, role: p.role, powers: t.powers,
        tracked: p.tracked === 1, lang: p.lang, active: p.active === 1, consented: p.consent_at !== null,
        device: p.phone_device, waiting: p.code_expires !== null && p.code_expires > Date.now(),
        editable: canManage(a, t), me: p.id === a.id,
      };
    }),
  });
});

function personFields(b: Record<string, unknown>) {
  const role = (["owner", "admin", "staff"] as Role[]).find((r) => r === b.role) ?? stop(400, "Choose a role.");
  const powers = Array.isArray(b.powers) ? b.powers.filter((x): x is string => typeof x === "string") : [];
  return {
    name: text(b.name, "Name"), title: optional(b.title, "Job"), phone: optional(b.phone, "Phone", 30),
    role, powers: role === "owner" ? [] : [...new Set(powers)], tracked: b.tracked === true, lang: b.lang === "en" ? "en" : "ar",
  };
}

async function makeCode(env: Env, personId: string): Promise<{ code: string; statements: D1PreparedStatement[] }> {
  const code = newCode();
  return {
    code,
    statements: [
      env.DB.prepare("DELETE FROM join_codes WHERE person_id = ?").bind(personId),
      env.DB.prepare("INSERT INTO join_codes (hash, person_id, expires_at) VALUES (?,?,?)").bind(await sha256(code), personId, Date.now() + CODE_LIFE),
    ],
  };
}

app.post("/people", async (c) => {
  need(c, "people.manage");
  const a = c.get("actor");
  const f = personFields(await body(c));
  const no = whyNotGrant(a, f.role, f.powers);
  if (no) stop(403, no);
  const id = newId();
  const { code, statements } = await makeCode(c.env, id);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO people (id, name, title, phone, role, powers, tracked, lang, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, f.name, f.title, f.phone, f.role, JSON.stringify(f.powers), f.tracked ? 1 : 0, f.lang, Date.now()),
    ...statements,
    audit(c.env, a.id, "person.added", id, { name: f.name, role: f.role, powers: f.powers }),
  ]);
  return c.json({ id, code });
});

async function managed(c: C): Promise<PersonRow> {
  need(c, "people.manage");
  const p = await c.env.DB.prepare("SELECT * FROM people WHERE id = ?").bind(c.req.param("id")!).first<PersonRow>();
  if (!p) return stop(404, "That person was not found.");
  if (!canManage(c.get("actor"), toActor(p))) stop(403, "You can't change this person.");
  return p;
}

app.put("/people/:id", async (c) => {
  const p = await managed(c);
  const a = c.get("actor");
  const b = await body(c);
  const f = personFields(b);
  const active = b.active !== false;
  const had = effective(p.role, JSON.parse(p.powers));
  // Only what is new needs to be theirs to give.
  const no = whyNotGrant(a, f.role, f.powers.filter((x) => f.role !== p.role || !had.includes(x as Power)));
  if (no) stop(403, no);
  if (p.role === "owner" && (f.role !== "owner" || !active)) {
    const others = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM people WHERE role = 'owner' AND active = 1 AND id <> ?").bind(p.id).first<{ n: number }>();
    if (others!.n === 0) stop(409, "Rosso needs at least one owner. Make someone else an owner first.");
  }
  const { name, title, phone, role, powers } = f;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE people SET name=?, title=?, phone=?, role=?, powers=?, tracked=?, lang=?, active=? WHERE id=?")
      .bind(name, title, phone, role, JSON.stringify(powers), f.tracked ? 1 : 0, f.lang, active ? 1 : 0, p.id),
    ...(active ? [] : [
      c.env.DB.prepare("DELETE FROM logins WHERE person_id = ?").bind(p.id),
      c.env.DB.prepare("DELETE FROM join_codes WHERE person_id = ?").bind(p.id),
    ]),
    audit(c.env, a.id, "person.changed", p.id, {
      before: { name: p.name, role: p.role, powers: had, active: p.active === 1 }, after: { name, role, powers, active },
    }),
  ]);
  return c.json({ ok: true });
});

app.post("/people/:id/code", async (c) => {
  const p = await managed(c);
  if (!p.active) stop(409, "Turn this person back on first.");
  const { code, statements } = await makeCode(c.env, p.id);
  await c.env.DB.batch([...statements, audit(c.env, c.get("actor").id, "person.new_code", p.id)]);
  return c.json({ code });
});

/* ---------- the bubble, rules and history ---------- */

app.put("/place", async (c) => {
  need(c, "place.manage");
  const b = await body(c);
  const before = await getPlace(c.env);
  const after = {
    name: text(b.name, "Name"), lat: num(b.lat, "Latitude", -90, 90), lng: num(b.lng, "Longitude", -180, 180),
    radiusM: Math.round(num(b.radiusM, "Bubble size", 50, 1000)),
  };
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE place SET name=?, lat=?, lng=?, radius_m=? WHERE id = 1").bind(after.name, after.lat, after.lng, after.radiusM),
    audit(c.env, c.get("actor").id, "place.changed", null, { before, after }),
  ]);
  return c.json(after);
});

const MAP_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.(com|com\.eg))$/;
app.post("/place/find", async (c) => {
  need(c, "place.manage");
  const link = text((await body(c)).link, "Link", 2000);
  const direct = parsePosition(link);
  if (direct) return c.json(direct);
  const fail = () => stop(400, "This link doesn't carry the exact position. In Google Maps, press and hold on the workshop, then copy the two numbers that appear and paste them here.");
  let url: URL;
  try {
    url = new URL(link.match(/https?:\/\/\S+/)?.[0] ?? "");
  } catch {
    return fail();
  }
  // Follow short links by hand, and only ever to Google Maps itself.
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== "https:" || !MAP_HOSTS.test(url.hostname)) return fail();
    const res = await fetch(url, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0", "accept-language": "en" } });
    const next = res.headers.get("location");
    if (!next) {
      const html = (await res.text()).slice(0, 2_000_000);
      const pin = html.match(/!3d-?\d+\.\d+!4d-?\d+\.\d+/)?.[0];
      const found = pin ? parsePosition(pin) : null;
      return found ? c.json(found) : fail();
    }
    url = new URL(next, url);
    const found = parsePosition(url.href);
    if (found) return c.json(found);
  }
  return fail();
});

app.get("/settings", async (c) => {
  need(c, "settings.manage");
  return c.json(await getSettings(c.env));
});
app.put("/settings", async (c) => {
  need(c, "settings.manage");
  const b = await body(c);
  const before = await getSettings(c.env);
  const after = Object.fromEntries(
    (Object.keys(SETTING_FIELDS) as SettingKey[]).map((k) => {
      const f = SETTING_FIELDS[k];
      return [k, Math.round(num(b[k], f.label, f.min, f.max))];
    }),
  );
  await c.env.DB.batch([
    ...Object.entries(after).map(([k, v]) =>
      c.env.DB.prepare("INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v)),
    audit(c.env, c.get("actor").id, "settings.changed", null, { before, after }),
  ]);
  return c.json(after);
});

app.get("/audit", async (c) => {
  need(c, "audit.view");
  const { results } = await c.env.DB.prepare(
    `SELECT audit.id, audit.at, action, detail, a.name AS actor, t.name AS target
     FROM audit LEFT JOIN people a ON a.id = actor_id LEFT JOIN people t ON t.id = target_id
     ORDER BY audit.at DESC LIMIT 200`,
  ).all<{ id: string; at: number; action: string; detail: string; actor: string; target: string | null }>();
  return c.json({ entries: results.map((r) => ({ ...r, detail: JSON.parse(r.detail) })) });
});

export default {
  fetch: app.fetch,
  scheduled: (_e, env, ctx) => ctx.waitUntil(purge(env)),
} satisfies ExportedHandler<Env>;
