import { useEffect, useState } from "react";
import { POWERS } from "../shared/access";
import { SETTING_FIELDS, type SettingKey, type Settings } from "../shared/settings";
import { api, type Me } from "./api";
import { useLang } from "./i18n";
import { Field, Problem, showWhen, useAction, useLoad } from "./ui";

export function RulesPage() {
  const { data, error } = useLoad<Settings>("/settings");
  const [s, setS] = useState<Record<SettingKey, string> | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  useEffect(() => {
    if (data && !s) setS(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])) as Record<SettingKey, string>);
  }, [data, s]);
  if (!s) return error ? <Problem>{error}</Problem> : <p className="loading">Loading…</p>;
  return (
    <div className="page narrow">
      <header className="page-head"><h1>Attendance rules</h1></header>
      <p>Changes apply to shifts from now on.</p>
      <form className="form rules" onSubmit={(e) => { e.preventDefault(); void act.run(async () => {
        await api("PUT", "/settings", Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number(v)])));
        setSaved(true);
      }); }}>
        {(Object.keys(SETTING_FIELDS) as SettingKey[]).map((k) => {
          const f = SETTING_FIELDS[k];
          return (
            <Field key={k} label={f.label} hint={f.detail}>
              <span className="unit">
                <input type="number" inputMode="numeric" required min={f.min} max={f.max} value={s[k]} onChange={(e) => { setSaved(false); setS((old) => old && { ...old, [k]: e.target.value }); }} />
                <span>{f.unit}</span>
              </span>
            </Field>
          );
        })}
        <Problem>{act.error}</Problem>
        <button className="primary" disabled={act.busy}>{saved ? "Rules saved" : "Save rules"}</button>
      </form>
    </div>
  );
}

type Entry = { id: string; at: number; action: string; actor: string; target: string | null; detail: any };
const powerLabel = (k: string) => POWERS.find((p) => p.key === k)?.label ?? k;

function describe(e: Entry): { what: string; more?: string } {
  const who = e.target ?? "someone";
  switch (e.action) {
    case "phone.joined": return { what: "joined on a phone", more: e.detail.device };
    case "web.signed_in": return { what: "signed in", more: e.detail.device };
    case "consent.given": return { what: "agreed to location recording" };
    case "password.changed": return { what: "changed their password" };
    case "person.added": return { what: `added ${who} as ${e.detail.role}`, more: e.detail.powers.map(powerLabel).join(", ") };
    case "person.new_code": return { what: `made a new code for ${who}` };
    case "person.changed": {
      const { before, after } = e.detail;
      const given = after.powers.filter((p: string) => !before.powers.includes(p)).map(powerLabel);
      const taken = after.role === "owner" ? [] : before.powers.filter((p: string) => !after.powers.includes(p)).map(powerLabel);
      return {
        what: before.active && !after.active ? `turned off ${who}` : !before.active && after.active ? `turned ${who} back on` : `changed ${who}`,
        more: [before.role !== after.role && `${before.role} → ${after.role}`, given.length && `Allowed: ${given.join(", ")}`, taken.length && `Stopped: ${taken.join(", ")}`].filter(Boolean).join(". "),
      };
    }
    case "hours.corrected": return { what: `corrected ${who}'s hours`, more: `“${e.detail.reason}”` };
    case "hours.correction_undone": return { what: `undid a correction for ${who}` };
    case "place.changed": {
      const { before, after } = e.detail;
      return { what: "changed the workshop bubble", more: before.radiusM !== after.radiusM ? `${before.radiusM} m → ${after.radiusM} m` : "Pin moved" };
    }
    case "settings.changed": {
      const { before, after } = e.detail;
      const diff = (Object.keys(SETTING_FIELDS) as SettingKey[]).filter((k) => before[k] !== after[k]);
      return { what: "changed the attendance rules", more: diff.map((k) => `${SETTING_FIELDS[k].label}: ${before[k]} → ${after[k]}`).join(", ") };
    }
    default: return { what: e.action };
  }
}

export function HistoryPage() {
  const { data, error } = useLoad<{ entries: Entry[] }>("/audit");
  return (
    <div className="page narrow">
      <header className="page-head"><h1>History</h1></header>
      <Problem>{error}</Problem>
      <ul className="history">
        {data?.entries.map((e) => {
          const d = describe(e);
          return <li key={e.id}><p><strong>{e.actor}</strong> {d.what}</p><small>{[showWhen(e.at), d.more].filter(Boolean).join(" · ")}</small></li>;
        })}
      </ul>
    </div>
  );
}

export function AccountPage({ me, reload, onSignOut }: { me: Me; reload: () => void; onSignOut: () => void }) {
  const { t, flip } = useLang();
  const [user, setUser] = useState("");
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const act = useAction();
  return (
    <div className="page narrow">
      <header className="page-head"><h1>{me.name}</h1></header>
      {me.role !== "staff" && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void act.run(async () => {
          await api("POST", "/me", me.hasPassword ? { current, password } : { username: user, password });
          setCurrent(""); setPassword(""); setDone(true); reload();
        }); }}>
          <h2>{me.hasPassword ? "Change password" : "Set a password"}</h2>
          <p className="hint">{me.hasPassword ? `You sign in as ${me.username}.` : "So you can sign in on a computer or another phone."}</p>
          {me.hasPassword
            ? <Field label="Current password"><input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
            : <Field label="Phone or email"><input required autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} /></Field>}
          <Field label="New password" hint="At least 10 characters."><input type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => { setPassword(e.target.value); setDone(false); }} /></Field>
          <Problem>{act.error}</Problem>
          <button className="primary" disabled={act.busy}>{done ? "Password saved" : "Save password"}</button>
        </form>
      )}
      <div className="actions">
        {me.tracked && <button onClick={flip}>{t.language}</button>}
        <button onClick={onSignOut}>{t.signOut}</button>
      </div>
    </div>
  );
}
