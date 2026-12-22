import { useCallback, useEffect, useState } from "react";
import { api, ApiError, deviceName, keepToken, loadToken, type Me } from "./api";
import { BoardPage } from "./Board";
import { HoursPage } from "./Hours";
import { LangContext, useLang, WORDS, type Lang } from "./i18n";
import { PeoplePage } from "./People";
import { PlacePage } from "./PlacePage";
import { AccountPage, HistoryPage, RulesPage } from "./Rules";
import { Consent, StaffHome } from "./Staff";
import { isNative, Tracker } from "./tracker";
import { Field, Problem, useAction, Wordmark } from "./ui";

const TABS = [
  { id: "me", label: "Me", show: (m: Me) => m.tracked },
  { id: "board", label: "Now", show: (m: Me) => m.powers.includes("board.view") },
  { id: "hours", label: "Hours", show: (m: Me) => m.powers.includes("hours.view") },
  { id: "people", label: "People", show: (m: Me) => m.powers.includes("people.manage") },
  { id: "place", label: "Bubble", show: (m: Me) => m.powers.includes("place.manage") },
  { id: "rules", label: "Rules", show: (m: Me) => m.powers.includes("settings.manage") },
  { id: "history", label: "History", show: (m: Me) => m.powers.includes("audit.view") },
  { id: "account", label: "Account", show: () => true },
] as const;
type Tab = (typeof TABS)[number]["id"];

const savedMe = (): Me | null => {
  try { return JSON.parse(localStorage.getItem("rosso-me") ?? "null"); } catch { return null; }
};

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<"loading" | "signedOut" | "ready" | "offline">("loading");
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem("rosso-lang") as Lang | null) ?? (navigator.language.startsWith("ar") ? "ar" : "en"));

  const reload = useCallback(async () => {
    try {
      const m = await api<Me>("GET", "/me");
      setMe(m);
      setLang(m.lang);
      localStorage.setItem("rosso-me", JSON.stringify({ ...m, today: null }));
      setState("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        localStorage.removeItem("rosso-me");
        await keepToken(null);
        if (isNative) await Tracker.stop();
        setMe(null);
        setState("signedOut");
      } else {
        // Offline in the workshop is normal: keep showing the last known person.
        const last = savedMe();
        if (last) { setMe((m) => m ?? last); setState("ready"); } else setState((s) => (s === "loading" ? "offline" : s));
      }
    }
  }, []);
  useEffect(() => void loadToken().then(reload), [reload]);
  useEffect(() => {
    const seen = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [reload]);

  const flip = () => {
    const next = lang === "ar" ? "en" : "ar";
    setLang(next);
    localStorage.setItem("rosso-lang", next);
    if (me) void api("POST", "/me", { lang: next }).catch(() => {});
  };
  const signOut = async () => {
    await api("POST", "/logout").catch(() => {});
    if (isNative) await Tracker.stop();
    await keepToken(null);
    localStorage.removeItem("rosso-me");
    location.hash = "";
    setMe(null);
    setState("signedOut");
  };

  return (
    <LangContext value={{ lang, t: WORDS[lang], flip }}>
      {state === "loading" ? <div className="splash"><Wordmark /></div>
        : state === "offline" ? <Offline retry={reload} />
        : !me ? <SignIn onDone={reload} />
        : me.tracked && !me.consented ? <Local><Consent onDone={reload} /></Local>
        : <Shell me={me} reload={reload} signOut={signOut} />}
    </LangContext>
  );
}

/** Staff-facing screens follow the person's language and reading direction. */
function Local({ children }: { children: React.ReactNode }) {
  const { lang } = useLang();
  return <div className="local" lang={lang} dir={lang === "ar" ? "rtl" : "ltr"}>{children}</div>;
}

function Offline({ retry }: { retry: () => void }) {
  const { t } = useLang();
  return <Local><main className="card-page"><Wordmark /><p>{t.offline}</p><button className="primary big" onClick={retry}>↻</button></main></Local>;
}

function Shell({ me, reload, signOut }: { me: Me; reload: () => void; signOut: () => void }) {
  const tabs = TABS.filter((t) => t.show(me));
  const read = () => tabs.find((t) => t.id === location.hash.slice(2))?.id ?? tabs[0]!.id;
  const [tab, setTab] = useState<Tab>(read);
  useEffect(() => {
    const go = () => { setTab(read()); scrollTo(0, 0); };
    addEventListener("hashchange", go);
    return () => removeEventListener("hashchange", go);
  });
  const go = (t: Tab) => (location.hash = `/${t}`);
  // Braces matter: newer browsers return a promise here, and React would try to call it on the next tab.
  useEffect(() => { document.querySelector(".top a[aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [tab]);
  const { t, flip } = useLang();

  // Someone with nothing but their own attendance gets one screen and no menus.
  if (tabs.length === 2 && me.tracked)
    return (
      <Local>
        <StaffHome me={me} reload={reload} />
        <footer className="staff-foot"><Wordmark /><button className="quiet" onClick={flip}>{t.language}</button></footer>
      </Local>
    );

  return (
    <div className="shell">
      <header className="top">
        <Wordmark />
        <nav aria-label="Main">
          {tabs.map((x) => <a key={x.id} href={`#/${x.id}`} aria-current={tab === x.id ? "page" : undefined}>{x.label}</a>)}
        </nav>
      </header>
      {tab === "me" ? <Local><StaffHome me={me} reload={reload} /></Local>
        : tab === "place" ? <PlacePage key={JSON.stringify(me.place)} place={me.place} onSaved={reload} />
        : (
          <main className="content">
            {tab === "board" && <BoardPage goPeople={me.powers.includes("people.manage") ? () => go("people") : null} />}
            {tab === "hours" && <HoursPage canEdit={me.powers.includes("hours.edit")} meId={me.id} isOwner={me.role === "owner"} />}
            {tab === "people" && <PeoplePage me={me} />}
            {tab === "rules" && <RulesPage />}
            {tab === "history" && <HistoryPage />}
            {tab === "account" && <AccountPage me={me} reload={reload} onSignOut={signOut} />}
          </main>
        )}
    </div>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const { t, flip } = useLang();
  const [mode, setMode] = useState<"code" | "password" | "setup">("code");
  const [f, setF] = useState({ code: "", username: "", password: "", name: "", setupKey: "" });
  const { busy, error, run, setError } = useAction();
  useEffect(() => {
    if (!isNative) void api<{ needed: boolean }>("GET", "/setup").then((r) => r.needed && setMode("setup")).catch(() => {});
  }, []);
  const set = (x: Partial<typeof f>) => setF((old) => ({ ...old, ...x }));
  const swap = (m: typeof mode) => { setError(null); setMode(m); };

  const submit = () =>
    run(async () => {
      const who = { native: isNative, device: deviceName() };
      const r = await api<{ token?: string }>("POST",
        mode === "code" ? "/join" : mode === "password" ? "/login" : "/setup",
        mode === "code" ? { code: f.code, ...who } : { ...f, ...who });
      if (r.token) await keepToken(r.token);
      onDone();
    }, (e) => {
      if (!(e instanceof ApiError)) return t.offline;
      if (e.status === 0) return t.offline;
      if (e.status === 429) return t.tooMany;
      if (e.status === 401) return mode === "code" ? t.badCode : t.badLogin;
      return e.message;
    });

  return (
    <Local>
      <main className="card-page">
        <Wordmark />
        <form className="form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {mode === "code" && <>
            <h1>{t.codeTitle}</h1>
            <p>{t.codeHelp}</p>
            <input
              className="code-input" dir="ltr" aria-label={t.code} required value={f.code} maxLength={11} placeholder="XXXX XXXX"
              autoCapitalize="characters" autoComplete="one-time-code" autoCorrect="off" spellCheck={false}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
            />
          </>}
          {mode === "setup" && <>
            <h1>Set up Rosso</h1>
            <p>You will be the first owner. This happens once.</p>
            <Field label="Setup key"><input type="password" required autoComplete="off" value={f.setupKey} onChange={(e) => set({ setupKey: e.target.value })} /></Field>
            <Field label="Your name"><input required autoComplete="name" value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          </>}
          {mode !== "code" && <>
            {mode === "password" && <h1>{t.signIn}</h1>}
            <Field label={t.user}><input required dir="ltr" autoComplete="username" value={f.username} onChange={(e) => set({ username: e.target.value })} /></Field>
            <Field label={t.password} hint={mode === "setup" ? "At least 10 characters." : undefined}>
              <input type="password" dir="ltr" required minLength={mode === "setup" ? 10 : 1} autoComplete={mode === "setup" ? "new-password" : "current-password"} value={f.password} onChange={(e) => set({ password: e.target.value })} />
            </Field>
          </>}
          <Problem>{error}</Problem>
          <button className="primary big" disabled={busy}>{mode === "code" ? t.join : mode === "password" ? t.signIn : "Create owner"}</button>
        </form>
        {mode !== "setup" && (
          <div className="under">
            <button className="quiet" onClick={() => swap(mode === "code" ? "password" : "code")}>{mode === "code" ? t.haveAccount : t.haveCode}</button>
            <button className="quiet" onClick={flip}>{t.language}</button>
          </div>
        )}
      </main>
    </Local>
  );
}
