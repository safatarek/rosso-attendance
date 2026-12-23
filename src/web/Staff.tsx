import { useCallback, useEffect, useState } from "react";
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
        <li>{isNative ? t.consentIn : t.consentTapIn}</li>
        <li>{isNative ? t.consentAway : t.consentTapAway}</li>
        <li>{t.consentWho}</li>
        {isNative && <li>{t.consentAlways}</li>}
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

const locate = () =>
  new Promise<GeolocationPosition>((ok, no) =>
    navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 }));

/** A website cannot follow a phone that has closed it, so on the web arriving and leaving are taps. */
function WebHome({ me, reload }: { me: Me; reload: () => void }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const inside = me.status === "in";

  async function tap() {
    setBusy(true);
    setNote("");
    try {
      let coords: GeolocationCoordinates | null = null;
      let refused = false;
      try {
        coords = (await locate()).coords;
      } catch (e) {
        refused = (e as GeolocationPositionError).code === 1;
      }
      const at = coords && { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
      const kind = at && classify(distanceM(at.lat, at.lng, me.place.lat, me.place.lng), at.accuracy, me.place.radiusM);
      if (!inside && kind !== "in") {
        setNote(kind === "out" ? t.tooFar : kind === "unsure" ? t.vague : refused ? t.fixDenied : t.noFix);
        return;
      }
      await api("POST", "/signals", { sentAt: Date.now(), signals: [{ at: Date.now(), kind: inside ? "out" : "in", ...at }] });
      if (inside && (kind === null || kind === "out")) setNote(t.leftAway);
      reload();
    } catch (e) {
      setNote(e instanceof ApiError && e.status === 409 ? t.phoneHasIt : t.sendFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Presence
      state={inside ? "in" : "out"} me={me}
      title={inside ? t.tapInTitle : t.tapOutTitle}
      body={inside ? t.tapInBody : t.tapOutBody}
    >
      <button className="big" disabled={busy} onClick={() => void tap()}>
        {busy ? t.checking : inside ? t.tapOut : t.tapIn}
      </button>
      {note && <p className="note" role="alert">{note}</p>}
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
            <p key={s.start}>{showTime(s.start, lang)} – {s.end === null ? t.now : s.end === s.start ? "…" : showTime(s.end, lang)}</p>
          ))}
        </section>
      )}
      {children}
    </main>
  );
}
