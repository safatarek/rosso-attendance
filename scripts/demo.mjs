// Fills a LOCAL database with an invented team and a week of attendance, to try the app.
// Usage: npm run dev:api, then in another terminal: npm run demo
const BASE = "http://localhost:8787/api";
const OWNER = { username: "owner@rosso.test", password: "rosso-demo-owner" };
const PIN = { lat: 29.9714364, lng: 31.4853452, accuracy: 25 };
const MIN = 60_000, HOUR = 60 * MIN;

async function call(method, path, body, auth = {}) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", "x-rosso": "1", ...auth }, body: body && JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${data.error}`);
  return { data, cookie: r.headers.get("set-cookie")?.split(";")[0] };
}

const { data: { needed } } = await call("GET", "/setup");
if (!needed) { console.log("The local database already has people in it. Nothing changed."); process.exit(0); }
const owner = { cookie: (await call("POST", "/setup", { ...OWNER, name: "Demo Owner", setupKey: "local-setup" })).cookie };

const now = Date.now();
const cairoMidnight = (ago) => {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo" }).format(now - ago * 24 * HOUR);
  return Date.parse(`${day}T00:00:00Z`) - 2 * HOUR; // winter time
};
const beats = (from, to) => {
  const out = [];
  for (let at = from; at <= to; at += 5 * MIN) out.push({ at, kind: "in", ...PIN });
  return out;
};
const wobble = (seed, spread) => Math.round((Math.abs(Math.sin(seed * 12.9898)) * 2 - 1) * spread) * MIN;

const TEAM = [
  ["Hany Adel", "BMW technician", "here"], ["Mahmoud Sayed", "Land Rover technician", "here"],
  ["Karim Nabil", "Diagnostics", "here"], ["Mostafa Reda", "Bodywork", "here"],
  ["Youssef Tarek", "Parts", "quiet"], ["Omar Fathy", "MINI technician", "gone"],
  ["Sara Emad", "Reception", "here"], ["Islam Gamal", "Apprentice", "off"], ["Tamer Ashraf", "Driver", "gone"],
];
for (const [i, [name, title, mode]] of TEAM.entries()) {
  const { data } = await call("POST", "/people", { name, title, phone: "", role: "staff", powers: title === "Reception" ? ["board.view"] : [], tracked: true, lang: i % 3 ? "ar" : "en" }, owner);
  const { data: { token } } = await call("POST", "/join", { code: data.code, native: true, device: i % 2 ? "iPhone" : "SM-A556E" });
  const me = { authorization: `Bearer ${token}` };
  await call("POST", "/me", { consent: true }, me);
  const signals = [];
  for (let ago = 5; ago >= 1; ago--) {
    if ((i + ago) % 6 === 0) continue;
    const start = cairoMidnight(ago) + 10 * HOUR + wobble(i * 7 + ago, 25);
    const end = cairoMidnight(ago) + 19 * HOUR + wobble(i * 3 + ago, 40);
    if (i === 1 && ago === 2) signals.push(...beats(start, start + 3 * HOUR), ...beats(start + 5 * HOUR, end), { at: end, kind: "out" });
    else signals.push(...beats(start, end), { at: end + MIN, kind: "out" });
  }
  const start = now - 6 * HOUR + wobble(i, 40);
  if (mode === "here") signals.push(...beats(start, now));
  if (mode === "quiet") signals.push(...beats(start, now - 35 * MIN));
  if (mode === "gone") signals.push(...beats(start, now - 70 * MIN), { at: now - 68 * MIN, kind: "out" });
  if (mode === "off") signals.push(...beats(start, now - 90 * MIN), { at: now - 88 * MIN, kind: "blocked", detail: "permission" });
  for (let k = 0; k < signals.length; k += 400) await call("POST", "/signals", { sentAt: Date.now(), signals: signals.slice(k, k + 400) }, me);
}
await call("POST", "/people", { name: "Mona Khaled", title: "Workshop manager", phone: "", role: "admin", powers: ["board.view", "people.manage", "hours.view", "hours.edit"], tracked: false, lang: "en" }, owner);
console.log(`Ready. Sign in at http://localhost:8787 as ${OWNER.username} / ${OWNER.password}`);
