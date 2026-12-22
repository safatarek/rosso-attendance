import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { TIME_ZONE } from "../shared/settings";
import { api, ApiError } from "./api";

/* ---------- time, always shown in Cairo ---------- */

const fmt = (o: Intl.DateTimeFormatOptions, locale = "en-GB") => new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, ...o });
const clock = fmt({ hour: "numeric", minute: "2-digit", hour12: true }, "en-US");
const clockAr = fmt({ hour: "numeric", minute: "2-digit", hour12: true }, "ar-EG");
const dayName = fmt({ weekday: "short", day: "numeric", month: "short" });
const stamp = fmt({ year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "sv-SE");

export const showTime = (at: number, lang: "ar" | "en" = "en") => (lang === "ar" ? clockAr : clock).format(at);
export const showDay = (day: string) => dayName.format(Date.parse(`${day}T12:00:00Z`));
export const showWhen = (at: number) => `${dayName.format(at)}, ${clock.format(at)}`;
/** "2026-12-22T10:05" on Cairo's clock, for a date and time field. */
export const toField = (at: number) => stamp.format(at).replace(" ", "T").slice(0, 16);
export function showSpan(ms: number): string {
  const min = Math.round(ms / 60_000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}
export function showAgo(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/* ---------- loading ---------- */

export function useLoad<T>(path: string | null, everyMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++latest.current;
    try {
      const d = await api<T>("GET", path);
      if (mine === latest.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (mine === latest.current) setError(messageOf(e));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    const again = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", again);
    const timer = everyMs ? setInterval(again, everyMs) : undefined;
    return () => {
      latest.current++;
      document.removeEventListener("visibilitychange", again);
      clearInterval(timer);
    };
  }, [reload, everyMs]);
  return { data, error, reload };
}

export const messageOf = (e: unknown) =>
  e instanceof ApiError
    ? e.status === 0 ? "No internet. Check your connection and try again." : e.message
    : "Something went wrong. Try again.";

/** Runs one action at a time, and keeps its error next to the button that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, explain: (e: unknown) => string = messageOf) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

/* ---------- pieces ---------- */

export const Wordmark = () => <span className="wordmark" dir="ltr">ROSSO</span>;

export const Problem = ({ children }: { children: ReactNode }) => (children ? <p className="problem" role="alert">{children}</p> : null);

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref} className="sheet" aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="quiet" onClick={onClose}>Close</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export const initials = (name: string) =>
  name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase();
