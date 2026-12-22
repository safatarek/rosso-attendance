import type { Power, Role } from "../shared/access";
import type { Place } from "../shared/geo";
import type { Shift } from "../shared/shifts";
import { isNative, Tracker } from "./tracker";

export type Status = "in" | "out" | "silent" | "blocked" | "waiting";
export type Me = {
  id: string; name: string; role: Role; powers: Power[]; lang: "ar" | "en"; tracked: boolean;
  consented: boolean; hasPassword: boolean; username: string | null; device: "phone" | "web";
  status: Status | null; today: { start: number; end: number | null }[] | null; place: Place; heartbeatMin: number;
};
export type BoardPerson = { id: string; name: string; title: string; status: Status; detail: string | null; lastAt?: number | null; shifts?: Shift[] };
export type Board = { place: Place; now: number; times: boolean; from?: number; to?: number; people: BoardPerson[] };
export type Correction = { batch: string; by: string; at: number; reason: string; undone: boolean; parts: { kind: "add" | "remove"; from: number; to: number }[] };
export type HoursPerson = { id: string; name: string; title: string; here: boolean; total: number; days: Record<string, number>; shifts: (Shift & { day: string })[]; corrections: Correction[] };
export type Person = {
  id: string; name: string; title: string; phone: string; role: Role; powers: Power[]; tracked: boolean; lang: "ar" | "en";
  active: boolean; consented: boolean; device: string | null; waiting: boolean; editable: boolean; me: boolean;
};

export const API_BASE: string = isNative ? (import.meta.env.VITE_API_BASE ?? "") : "";
let token: string | null = null;

/** The installed app keeps its sign-in in the phone's own secure storage. */
export async function loadToken() {
  if (isNative) token = (await Tracker.getToken()).token;
}
export async function keepToken(t: string | null) {
  token = t;
  if (isNative) await Tracker.setToken({ token: t });
}
export const currentToken = () => token;

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T = { ok: true }>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API_BASE}/api${path}`, {
      method,
      headers: {
        "x-rosso": "1",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "offline");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, (data as { error?: string }).error ?? "Something went wrong. Try again.");
  return data as T;
}

export const deviceName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : (ua.match(/Android [\d.]+; ([^);]+)/)?.[1] ?? (/Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : "Computer"));
};
