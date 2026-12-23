import { useState } from "react";
import { POWERS, STAFF_POWERS, type Power, type Role } from "../shared/access";
import { api, type Me, type Person, API_BASE } from "./api";
import { Field, Problem, Sheet, useAction, useLoad } from "./ui";

const ADMIN_START: Power[] = ["board.view", "people.manage", "hours.view", "hours.edit"];
const ROLE: Record<Role, string> = { owner: "Owner", admin: "Admin", staff: "Staff" };

const phoneState = (p: Person) =>
  !p.active ? "Turned off"
  : p.waiting ? "Has a code, not joined yet"
  : !p.tracked ? "Attendance not recorded"
  : p.device && p.consented ? `Joined on ${p.device}`
  : p.device ? `Joined on ${p.device}, hasn't agreed yet`
  : "No phone joined";

export function PeoplePage({ me }: { me: Me }) {
  const { data, error, reload } = useLoad<{ people: Person[] }>("/people");
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  const [code, setCode] = useState<{ person: Pick<Person, "name" | "phone">; code: string } | null>(null);
  return (
    <div className="page">
      <header className="page-head">
        <h1>People</h1>
        <button className="primary" onClick={() => setEditing("new")}>Add person</button>
      </header>
      <Problem>{error}</Problem>
      <ul className="people">
        {data?.people.map((p) => (
          <li key={p.id} className={p.active ? "" : "off"}>
            <button className="person-row" disabled={!p.editable} onClick={() => setEditing(p)}>
              <span className="who"><strong>{p.name}{p.me && " (you)"}</strong><small>{p.title || ROLE[p.role]}</small></span>
              <span className={`role role-${p.role}`}>{ROLE[p.role]}</span>
              <small className="phone-state">{phoneState(p)}</small>
            </button>
          </li>
        ))}
      </ul>
      {editing && (
        <EditPerson
          me={me} person={editing === "new" ? null : editing} onClose={() => setEditing(null)}
          onSaved={(made) => { setEditing(null); if (made) setCode(made); void reload(); }}
        />
      )}
      {code && <ShowCode {...code} onClose={() => setCode(null)} />}
    </div>
  );
}

type Made = { person: Pick<Person, "name" | "phone">; code: string } | null;

function EditPerson({ me, person, onClose, onSaved }: { me: Me; person: Person | null; onClose: () => void; onSaved: (made: Made) => void }) {
  const [f, setF] = useState({
    name: person?.name ?? "", title: person?.title ?? "", phone: person?.phone ?? "",
    role: person?.role ?? ("staff" as Role), powers: person?.powers ?? ([] as Power[]),
    tracked: person?.tracked ?? true, lang: person?.lang ?? ("ar" as "ar" | "en"), active: person?.active ?? true,
  });
  const set = (x: Partial<typeof f>) => setF((old) => ({ ...old, ...x }));
  const { busy, error, run } = useAction();
  const isOwner = me.role === "owner";

  const setRole = (role: Role) =>
    // A new admin starts with the everyday work. Rules, the bubble and history are an extra tick.
    set({ role, powers: role === "admin" ? (person?.role === "admin" ? person.powers : ADMIN_START) : f.powers.filter((p) => STAFF_POWERS.includes(p)) });

  const save = () =>
    run(async () => {
      if (person) {
        await api("PUT", `/people/${person.id}`, f);
        onSaved(null);
      } else {
        const { code } = await api<{ code: string }>("POST", "/people", f);
        onSaved({ person: f, code });
      }
    });

  return (
    <Sheet title={person ? person.name : "Add person"} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name"><input required maxLength={80} autoComplete="off" value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <div className="pair">
          <Field label="Job"><input maxLength={80} value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="BMW technician" /></Field>
          <Field label="WhatsApp number"><input type="tel" maxLength={30} value={f.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="010…" /></Field>
        </div>
        {isOwner && (
          <fieldset>
            <legend>Role</legend>
            <div className="seg">
              {(["staff", "admin", "owner"] as const).map((r) => (
                <button key={r} type="button" aria-pressed={f.role === r} onClick={() => setRole(r)}>{ROLE[r]}</button>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend>What {f.name.trim().split(/\s+/)[0] || "this person"} can do</legend>
          {f.role === "owner" ? <p className="hint">Owners can do everything.</p> : (
            <ul className="powers">
              {POWERS.map((p) => {
                const locked = f.role === "staff" && !p.staff;
                const notMine = !me.powers.includes(p.key) && !f.powers.includes(p.key);
                if (locked) return null;
                return (
                  <li key={p.key}>
                    <label>
                      <input
                        type="checkbox" checked={f.powers.includes(p.key)} disabled={notMine}
                        onChange={(e) => set({ powers: e.target.checked ? [...f.powers, p.key] : f.powers.filter((x) => x !== p.key) })}
                      />
                      <span><strong>{p.label}</strong><small>{notMine ? "You don't have this, so you can't give it." : p.detail}</small></span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {f.role === "staff" && <p className="hint">Staff can never see hours. Only owners and admins can.</p>}
        </fieldset>
        <label className="switch">
          <input type="checkbox" checked={f.tracked} onChange={(e) => set({ tracked: e.target.checked })} />
          <span><strong>Record attendance</strong><small>Turn off for people who don't work set hours, such as owners.</small></span>
        </label>
        <Field label="App language">
          <select value={f.lang} onChange={(e) => set({ lang: e.target.value as "ar" | "en" })}>
            <option value="ar">العربية</option><option value="en">English</option>
          </select>
        </Field>
        <Problem>{error}</Problem>
        <div className="actions"><button className="primary" disabled={busy}>{person ? "Save changes" : "Add and get code"}</button></div>
        {person && (
          <div className="actions split">
            {f.active && (
              <button type="button" disabled={busy} onClick={() => run(async () => {
                const { code } = await api<{ code: string }>("POST", `/people/${person.id}/code`);
                onSaved({ person, code });
              })}>New phone? Get a new code</button>
            )}
            <button type="button" className={f.active ? "danger" : ""} disabled={busy} onClick={() => run(async () => {
              await api("PUT", `/people/${person.id}`, { ...person, active: !person.active });
              onSaved(null);
            })}>{person.active ? "Turn off this person" : "Turn back on"}</button>
          </div>
        )}
      </form>
    </Sheet>
  );
}

function ShowCode({ person, code, onClose }: NonNullable<Made> & { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const nice = `${code.slice(0, 4)} ${code.slice(4)}`;
  const link = API_BASE || location.origin;
  const message = `أهلاً ${person.name}، ده كود حضور روسو: ${nice}\nافتح ${link} وضيفه على الشاشة الرئيسية، وبعدين افتحه من الأيقونة واكتب الكود. الكود بيشتغل مرة واحدة وصالح لمدة ٧ أيام.\n\nHi ${person.name}, your Rosso attendance code is ${nice}. Open ${link}, add it to your home screen, then open it from the icon and type the code. It works once and lasts 7 days.`;
  // Egyptian mobiles are written 01…, and WhatsApp needs them as 201….
  const digits = person.phone.replace(/\D/g, "").replace(/^00/, "").replace(/^0(?=1\d{9}$)/, "20");
  return (
    <Sheet title={`${person.name}'s code`} onClose={onClose}>
      <p className="code" dir="ltr">{nice}</p>
      <p>{person.name} types this into Rosso once. It lasts 7 days and is shown only now. You can always make a new one.</p>
      <div className="actions">
        <a className="button primary" target="_blank" rel="noreferrer" href={`https://wa.me/${digits}?text=${encodeURIComponent(message)}`}>Send on WhatsApp</a>
        <button onClick={() => void navigator.clipboard.writeText(message).then(() => setCopied(true))}>{copied ? "Copied" : "Copy message"}</button>
      </div>
    </Sheet>
  );
}
