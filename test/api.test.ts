import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker from "../src/server/index";
import { purge } from "../src/server/data";
import { correctionsFor } from "../src/shared/shifts";
import type { Env } from "../src/server/env";

const ROSSO = { lat: 29.9714364, lng: 31.4853452, accuracy: 20 };
const MIN = 60_000;
let env: Env;
let dispose: () => Promise<void>;

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false });
  env = { ...proxy.env, SETUP_KEY: "test-setup-key" };
  dispose = proxy.dispose;
  const sql = readdirSync("migrations").sort().map((f) => readFileSync(`migrations/${f}`, "utf8")).join("\n").replace(/--.*$/gm, "");
  await env.DB.batch(sql.split(";").map((s) => s.trim()).filter(Boolean).map((s) => env.DB.prepare(s)));
});
afterAll(() => dispose());

type Res = { status: number; body: any; cookie: string | null };
async function call(method: string, path: string, body?: unknown, auth?: { token?: string; cookie?: string }, headers: Record<string, string> = {}): Promise<Res> {
  const waits: Promise<unknown>[] = [];
  const r = await worker.fetch(
    new Request(`https://rosso.test/api${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(auth?.token ? { authorization: `Bearer ${auth.token}` } : {}),
        ...(auth?.cookie ? { cookie: auth.cookie, "x-rosso": "1" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as any,
    env, { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} } as any,
  );
  await Promise.all(waits);
  return { status: r.status, body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] ?? null };
}

const person = (over: object) => ({ name: "Someone", role: "staff", powers: [], tracked: true, lang: "ar", ...over });
async function join(code: string, native = true) {
  const r = await call("POST", "/join", { code, native, device: "Test phone" });
  expect(r.status).toBe(200);
  return native ? { token: r.body.token as string } : { cookie: r.cookie! };
}

describe("Rosso attendance API", () => {
  let owner: { cookie: string };
  let admin: { cookie?: string; token?: string };
  let hany: { token?: string }; let hanyId: string;
  const now = Date.now();
  const send = (auth: object, signals: object[], sentAt = Date.now()) => call("POST", "/signals", { sentAt, signals }, auth);
  const inside = (at: number, over = {}) => ({ at, kind: "in", ...ROSSO, ...over });
  const hoursOf = async (id: string) => {
    const d = (n: number) => new Date(now + n * 86_400_000).toISOString().slice(0, 10);
    const r = await call("GET", `/hours?from=${d(-3)}&to=${d(1)}`, undefined, owner);
    return r.body.people.find((p: any) => p.id === id);
  };

  it("sets up one owner, once", async () => {
    const me = { name: "Owner", username: "owner@rosso.test", password: "a-long-password" };
    expect((await call("POST", "/setup", { ...me, setupKey: "wrong" })).status).toBe(403);
    const ok = await call("POST", "/setup", { ...me, setupKey: "test-setup-key" });
    expect(ok.status).toBe(200);
    owner = { cookie: ok.cookie! };
    expect((await call("POST", "/setup", { ...me, setupKey: "test-setup-key" })).status).toBe(409);
  });

  it("creates an admin with a chosen list of powers, and a technician", async () => {
    const a = await call("POST", "/people", person({ name: "Mona", role: "admin", powers: ["people.manage", "board.view"], tracked: false }), owner);
    admin = await join(a.body.code, false);
    const h = await call("POST", "/people", person({ name: "Hany", title: "BMW technician" }), admin);
    expect(h.status).toBe(200);
    hanyId = h.body.id;
    hany = await join(h.body.code);
    expect((await call("POST", "/join", { code: h.body.code, native: true })).status).toBe(401); // single use
  });

  it("refuses signals until the person has agreed", async () => {
    expect((await send(hany, [inside(now)])).status).toBe(403);
    expect((await call("POST", "/me", { consent: true }, hany)).status).toBe(200);
  });

  it("checks in, counts, and checks out", async () => {
    const start = now - 5 * 60 * MIN;
    const day = Array.from({ length: 49 }, (_, i) => inside(start + i * 5 * MIN)); // 4 h of reports
    expect((await send(hany, day)).status).toBe(200);
    await send(hany, [{ at: start + 243 * MIN, kind: "out" }]);
    const p = await hoursOf(hanyId);
    expect(p.shifts).toMatchObject([{ start, end: start + 243 * MIN, open: false, reason: "left" }]);
    expect(p.total).toBe(243 * MIN);
    expect((await call("GET", "/me", undefined, hany)).body.status).toBe("out");
  });

  it("sending the same signals twice changes nothing", async () => {
    const before = await hoursOf(hanyId);
    await send(hany, [inside(now - 5 * 60 * MIN), { at: now - 5 * 60 * MIN + 243 * MIN, kind: "out" }]);
    expect((await hoursOf(hanyId)).shifts).toEqual(before.shifts);
  });

  it("does not take 'inside' on trust, and never stores where someone is", async () => {
    await send(hany, [inside(now - 30 * MIN, { lat: 30.05, lng: 31.23 })]); // central Cairo
    expect((await call("GET", "/me", undefined, hany)).body.status).toBe("out");
    await send(hany, [{ at: now - 29 * MIN, kind: "out", lat: 30.05, lng: 31.23, accuracy: 9 }]);
    const rows = JSON.stringify((await env.DB.prepare("SELECT * FROM signals WHERE at >= ?").bind(now - 31 * MIN).all()).results);
    expect(rows).not.toMatch(/30\.05|31\.23/);
    expect(rows).toMatch(/"distance_m":null,"accuracy_m":null/);
  });

  it("says 'here now' only while the phone confirms it, and counts nothing after that", async () => {
    const p = await call("POST", "/people", person({ name: "Omar" }), owner);
    const omar = await join(p.body.code);
    await call("POST", "/me", { consent: true }, omar);
    const t = Date.now();
    await send(omar, [inside(t - 32 * MIN), inside(t - 2 * MIN)]);
    expect(await hoursOf(p.body.id)).toMatchObject({ here: true, total: 30 * MIN });
    await send(omar, [{ at: t - MIN, kind: "blocked", detail: "permission" }]);
    expect(await hoursOf(p.body.id)).toMatchObject({ here: false, total: 30 * MIN });
  });

  it("on the website, a tap checks in from the workshop only, and counts until they tap out", async () => {
    const p = await call("POST", "/people", person({ name: "Sara" }), owner);
    const sara = await join(p.body.code, false);
    await call("POST", "/me", { consent: true }, sara);
    const t = Date.now();
    const status = async () => (await call("GET", "/me", undefined, sara)).body.status;

    await send(sara, [inside(t - 200 * MIN, { lat: 29.99 })]);
    expect(await status()).toBe("waiting");

    // Hours go by with nothing heard, and she is still checked in.
    await send(sara, [inside(t - 180 * MIN)]);
    expect(await status()).toBe("in");
    expect(await hoursOf(p.body.id)).toMatchObject({ here: true, total: 0 });

    // A second tap from elsewhere (a stale tab) neither restarts nor ends the shift.
    await send(sara, [inside(t - 90 * MIN, { lat: 29.99 })]);
    await send(sara, [{ at: t - MIN, kind: "out", ...ROSSO }]);
    expect(await status()).toBe("out");
    expect(await hoursOf(p.body.id)).toMatchObject({ total: 179 * MIN });
  });

  it("does not count a 'leaving' tap made away from the workshop until a manager confirms it", async () => {
    const p = await call("POST", "/people", person({ name: "Nour" }), owner);
    const nour = await join(p.body.code, false);
    await call("POST", "/me", { consent: true }, nour);
    const t = Date.now();
    await send(nour, [inside(t - 180 * MIN)]);
    await send(nour, [{ at: t - MIN, kind: "out", ...ROSSO, lat: 29.99 }]);
    const before = await hoursOf(p.body.id);
    expect(before.total).toBe(0);
    expect(before.shifts).toMatchObject([{ reason: "forgot", heardAgainAt: t - MIN }]);

    const [s] = before.shifts;
    const parts = correctionsFor(s, { start: s.start, end: t - 60 * MIN });
    expect((await call("POST", "/corrections", { personId: p.body.id, reason: "Left at five", parts }, owner)).status).toBe(200);
    expect(await hoursOf(p.body.id)).toMatchObject({ total: 120 * MIN });
  });

  it("corrects a phone whose clock is two hours wrong", async () => {
    const wrong = 120 * MIN;
    await send(hany, [inside(now - 10 * MIN + wrong), inside(now - 5 * MIN + wrong)], Date.now() + wrong);
    const last = (await hoursOf(hanyId)).shifts.at(-1);
    expect(Math.abs(last.start - (now - 10 * MIN))).toBeLessThan(5000);
    expect(last.open).toBe(true);
    expect((await call("GET", "/me", undefined, hany)).body.status).toBe("in");
  });

  it("keeps hours from everyone without hours access, on every route", async () => {
    for (const who of [hany, admin]) {
      expect((await call("GET", "/hours?from=2026-01-01&to=2026-01-02", undefined, who)).status).toBe(403);
      expect((await call("GET", "/audit", undefined, who)).status).toBe(403);
      expect((await call("POST", "/corrections", {}, who)).status).toBe(403);
    }
    expect((await call("GET", "/board", undefined, hany)).status).toBe(403);
    const board = await call("GET", "/board", undefined, admin); // may see the board, not hours
    expect(board.body.people[0]).toEqual({ id: hanyId, name: "Hany", title: "BMW technician", status: "in", detail: null });
    expect((await call("GET", "/me", undefined, hany)).body.today).toBeNull();
  });

  it("blocks every way of climbing the ladder", async () => {
    expect((await call("POST", "/people", person({ role: "admin" }), admin)).status).toBe(403);
    expect((await call("POST", "/people", person({ powers: ["place.manage"] }), admin)).status).toBe(403);
    expect((await call("POST", "/people", person({ powers: ["hours.view"] }), owner)).status).toBe(403);
    const people = (await call("GET", "/people", undefined, admin)).body.people;
    const id = (n: string) => people.find((p: any) => p.name === n).id;
    expect((await call("POST", `/people/${id("Owner")}/code`, undefined, admin)).status).toBe(403);
    expect((await call("PUT", `/people/${id("Mona")}`, person({ name: "Mona", role: "admin", powers: ["hours.view"] }), admin)).status).toBe(403);
    expect((await call("PUT", `/people/${id("Owner")}`, person({ name: "Owner", role: "staff" }), owner)).status).toBe(409);
    expect((await call("GET", "/people", undefined, hany)).status).toBe(403);
  });

  it("corrections change the total, keep the original, and can be undone", async () => {
    const before = await hoursOf(hanyId);
    const first = before.shifts[0];
    const parts = [{ kind: "add", from: first.start - 30 * MIN, to: first.start }];
    expect((await call("POST", "/corrections", { personId: hanyId, reason: "", parts }, owner)).status).toBe(400);
    expect((await call("POST", "/corrections", { personId: hanyId, reason: "Phone was charging", parts }, owner)).status).toBe(200);
    const after = await hoursOf(hanyId);
    expect(after.shifts[0]).toMatchObject({ start: first.start - 30 * MIN, corrected: true });
    expect(after.corrections[0]).toMatchObject({ by: "Owner", reason: "Phone was charging" });
    await call("POST", `/corrections/${after.corrections[0].batch}/undo`, undefined, owner);
    expect((await hoursOf(hanyId)).shifts[0]).toEqual(first);
  });

  it("a new phone signs the old one out, and turning someone off signs them out", async () => {
    const { code } = (await call("POST", `/people/${hanyId}/code`, undefined, admin)).body;
    const fresh = await join(code.toLowerCase().replace(/^(.{4})/, "$1 "));
    expect((await call("GET", "/me", undefined, hany)).status).toBe(401);
    expect((await call("GET", "/me", undefined, fresh)).status).toBe(200);
    await call("PUT", `/people/${hanyId}`, person({ name: "Hany", active: false }), admin);
    expect((await call("GET", "/me", undefined, fresh)).status).toBe(401);
  });

  it("another website cannot act with a signed-in browser's cookie", async () => {
    const r = await call("PUT", "/settings", {}, undefined, { cookie: owner.cookie });
    expect(r.status).toBe(403);
  });

  it("limits password guessing, and works for the right password", async () => {
    const u = { username: "owner@rosso.test", password: "a-long-password" };
    expect((await call("POST", "/login", u)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await call("POST", "/login", { ...u, password: "nope" })).status).toBe(401);
    expect((await call("POST", "/login", u)).status).toBe(429);
  });

  it("deletes old signals but keeps the hours, even when a new signal follows", async () => {
    const add = await call("POST", "/people", person({ name: "Samir" }), owner);
    const samir = await join(add.body.code);
    await call("POST", "/me", { consent: true }, samir);
    const old = now - 6 * 86_400_000;
    await send(samir, [inside(old), inside(old + 30 * MIN), inside(old + 60 * MIN), { at: old + 61 * MIN, kind: "out" }]);
    await purge(env, now + 95 * 86_400_000);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM signals").first<{ n: number }>())!.n).toBe(0);
    await send(samir, [inside(Date.now())]);
    const { results } = await env.DB.prepare("SELECT end_at - start_at AS ms FROM shifts WHERE person_id = ? ORDER BY start_at").bind(add.body.id).all();
    expect(results).toEqual([{ ms: 61 * MIN }, { ms: 0 }]);
  });
});
