import { useCallback, useEffect, useRef, useState } from "react";
import { classify, distanceM } from "../shared/geo";
import { api, API_BASE, ApiError, type Me } from "./api";
import { useLang } from "./i18n";
import { isNative, platform, Tracker, type TrackerStatus } from "./tracker";
import { Problem, showTime, useAction, Wordmark } from "./ui";

export function Consent({ onDone }: { onDone: () => void }) {
  const { t } = useLang();
  const { busy, error, run } = useAction();
  return (
    <main className="card-page">
      <Wordmark />
      <h1>{t.consentTitle}</h1>
      <ul className="facts">
        <li>{t.consentIn}</li>
        <li>{t.consentAway}</li>
        <li>{t.consentWho}</li>
        <li>{t.consentAlways}</li>
      </ul>
      <Problem>{error}</Problem>
      <button className="primary big" disabled={busy} onClick={() => run(async () => { await api("POST", "/me", { consent: true }); onDone(); })}>
        {t.agree}
      </button>
    </main>
  );
}

/** Starts the phone's own tracker once it may run, and keeps this screen in step with it. */
function useNativeTracker(me: Me) {
  const { t } = useLang();
  const [status, setStatus] = useState<TrackerStatus | null>(null);
  const read = useCallback(() => void Tracker.status().then(setStatus), []);
  useEffect(() => {
    read();
    const sub = Tracker.addListener("change", read);
    const seen = () => document.visibilityState === "visible" && read();
    document.addEventListener("visibilitychange", seen);
    return () => {
      void sub.then((s) => s.remove());
      document.removeEventListener("visibilitychange", seen);
    };
  }, [read]);
  const { lat, lng, radiusM } = me.place;
  useEffect(() => {
    void Tracker.start({
      apiBase: API_BASE, lat, lng, radiusM, heartbeatMin: me.heartbeatMin, title: "Rosso", text: t.inTitle,
    }).then(read);
  }, [lat, lng, radiusM, me.heartbeatMin, t.inTitle, status?.permission, read]);
  return { status, setStatus };
}

type Seen = "in" | "out" | "finding" | "denied" | "phone";
/** In a browser the best that can be done: check in while this page is open. */
function useWebTracker(me: Me, reload: () => void): Seen {
  const [seen, setSeen] = useState<Seen>("finding");
  const sent = useRef({ kind: "", at: 0 });
  useEffect(() => {
    if (!navigator.geolocation) return setSeen("denied");
    const id = navigator.geolocation.watchPosition(
      ({ coords, timestamp }) => {
        const { latitude: lat, longitude: lng, accuracy } = coords;
        const kind = classify(distanceM(lat, lng, me.place.lat, me.place.lng), accuracy, me.place.radiusM);
        if (kind === "unsure") return;
        setSeen(kind);
        const due = kind === "in" ? me.heartbeatMin * 60_000 : 6 * 3_600_000;
        if (kind === sent.current.kind && Date.now() - sent.current.at < due) return;
        sent.current = { kind, at: Date.now() };
        const signal = kind === "in" ? { at: timestamp, kind, lat, lng, accuracy } : { at: timestamp, kind };
        api("POST", "/signals", { sentAt: Date.now(), signals: [signal] }).then(reload, (e) => {
          sent.current = { kind: "", at: 0 };
          if (e instanceof ApiError && e.status === 409) setSeen("phone");
        });
      },
      (e) => e.code === e.PERMISSION_DENIED && setSeen("denied"),
      { enableHighAccuracy: true, maximumAge: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [me.place.lat, me.place.lng, me.place.radiusM, me.heartbeatMin]);
  return seen;
}

export function StaffHome({ me, reload }: { me: Me; reload: () => void }) {
  return isNative ? <NativeHome me={me} reload={reload} /> : <WebHome me={me} reload={reload} />;
}

function NativeHome({ me, reload }: { me: Me; reload: () => void }) {
  const { t } = useLang();
  const { status, setStatus } = useNativeTracker(me);
  const { busy, run } = useAction();
  // The server knows more once a waiting signal has gone out, so ask again then too.
  useEffect(() => { reload(); }, [status?.inside, status?.queued]); // eslint-disable-line react-hooks/exhaustive-deps

  const inside = status?.inside;
  if (!status) return <Presence state="finding" title={t.findingTitle} body={t.findingBody} me={me} />;
  if (status.permission === "notAsked")
    return (
      <main className="card-page">
        <Wordmark />
        <h1>{t.permTitle}</h1>
        <p>{t.permBody}</p>
        <ol className="facts">
          <li>{platform === "ios" ? t.permIos1 : t.permAndroid1}</li>
          <li>{platform === "ios" ? t.permIos2 : t.permAndroid2}</li>
        </ol>
        {platform === "ios" && <p>{t.permIosLater}</p>}
        <button className="primary big" disabled={busy} onClick={() => run(async () => setStatus(await Tracker.askPermission()))}>{t.allow}</button>
      </main>
    );

  const fix =
    status.permission === "denied" ? t.fixDenied
    : status.permission === "whileUsing" ? (platform === "ios" ? t.fixAlways : t.fixAlwaysAndroid)
    : !status.precise ? t.fixPrecise
    : me.status === "blocked" ? t.mock
    : null;
  if (fix)
    return (
      <Presence state="problem" title={t.problemTitle} body={fix} me={me}>
        <button className="primary big" onClick={() => void Tracker.openSettings()}>{t.openSettings}</button>
      </Presence>
    );
  return (
    <Presence
      state={inside === null || inside === undefined ? "finding" : inside ? "in" : "out"} me={me}
      title={inside == null ? t.findingTitle : inside ? t.inTitle : t.outTitle}
      body={inside == null ? t.findingBody : inside ? t.inBody : t.outBody}
    >
      {status.queued > 0 && <p className="note">{t.queued}</p>}
      {status.batteryLimited && (
        <div className="note">
          <strong>{t.batteryTitle}</strong>
          <p>{t.batteryBody}</p>
          <button onClick={() => void Tracker.askBattery()}>{t.batteryButton}</button>
        </div>
      )}
      {!status.batteryLimited && status.unusedLimited && (
        <div className="note">
          <strong>{t.unusedTitle}</strong>
          <p>{t.unusedBody}</p>
          <button onClick={() => void Tracker.askUnused()}>{t.unusedButton}</button>
        </div>
      )}
    </Presence>
  );
}

function WebHome({ me, reload }: { me: Me; reload: () => void }) {
  const { t } = useLang();
  const seen = useWebTracker(me, reload);
  if (seen === "phone")
    return <Presence state={me.status === "in" ? "in" : "out"} title={me.status === "in" ? t.inTitle : t.outTitle} body={t.phoneHasIt} me={me} />;
  if (seen === "denied") return <Presence state="problem" title={t.problemTitle} body={t.fixDenied} me={me} />;
  return (
    <Presence
      state={seen} me={me}
      title={seen === "finding" ? t.findingTitle : seen === "in" ? t.inTitle : t.outTitle}
      body={seen === "finding" ? t.findingBody : seen === "in" ? t.inBody : t.outBody}
    >
      <p className="note">{t.webOnly}</p>
    </Presence>
  );
}

function Presence({ state, title, body, me, children }: {
  state: "in" | "out" | "finding" | "problem"; title: string; body: string; me: Me; children?: React.ReactNode;
}) {
  const { lang, t } = useLang();
  return (
    <main className={`presence presence-${state}`} aria-live="polite">
      <svg className="presence-ring" viewBox="0 0 300 200" aria-hidden="true">
        <circle className="ring" cx="150" cy="100" r="78" />
        <circle className="ripple" cx="150" cy="100" r="78" />
        <circle className="you" r="15" cx="150" cy="100" />
      </svg>
      <h1>{title}</h1>
      <p className="lead">{body}</p>
      {me.today && me.today.length > 0 && (
        <section className="mine">
          <h2>{t.today}</h2>
          {me.today.map((s) => (
            <p key={s.start}>{showTime(s.start, lang)} – {s.end === null ? t.now : showTime(s.end, lang)}</p>
          ))}
        </section>
      )}
      {children}
    </main>
  );
}
