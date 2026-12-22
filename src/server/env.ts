import type { Actor, Role } from "../shared/access";

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Needed once, to create the first owner. */
  SETUP_KEY?: string;
};

export type PersonRow = {
  id: string; name: string; title: string; phone: string; role: Role; powers: string;
  tracked: number; lang: "ar" | "en"; active: number; username: string | null; password: string | null;
  consent_at: number | null; last_kind: string | null; last_detail: string | null; last_at: number | null; created_at: number;
};

export type Vars = { person: PersonRow; actor: Actor; login: { hash: string; kind: "phone" | "web" } };
export type App = { Bindings: Env; Variables: Vars };
