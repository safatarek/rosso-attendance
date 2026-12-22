import type { Context } from "hono";
import type { Env } from "./env";

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

export const newId = () => crypto.randomUUID();
export const newToken = () => b64(crypto.getRandomValues(new Uint8Array(32)));

/** Eight characters nobody can misread aloud: no 0/O, 1/I/L, or U/V pairs. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTWXYZ";
export function newCode(): string {
  let out = "";
  while (out.length < 8) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]!;
    if (b < 232) out += ALPHABET[b % 29]; // 232 = 8 * 29, so every character is equally likely
  }
  return out;
}
export const cleanCode = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, "");

export async function sha256(s: string): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** Compares without leaking, by timing, how much of a secret was right. */
export async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= x![i]! ^ y![i]!;
  return diff === 0;
}

// 100,000 is the most PBKDF2 rounds Cloudflare Workers allow.
const ROUNDS = 100_000;
async function derive(password: string, salt: Uint8Array, rounds: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: rounds }, key, 256);
  return b64(new Uint8Array(bits));
}
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${ROUNDS}.${b64(salt)}.${await derive(password, salt, ROUNDS)}`;
}
const DUMMY = `${ROUNDS}.AAAAAAAAAAAAAAAAAAAAAA.x`;
/** Does the same work for an unknown user, so timing does not reveal who has an account. */
export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const [rounds, salt, hash] = (stored ?? DUMMY).split(".");
  const ok = await same(await derive(password, unb64(salt!), Number(rounds)), hash!);
  return ok && stored !== null;
}

/** Counts a try against a limit. Returns false once the limit is used up. */
export async function allowTry(env: Env, key: string, max: number, windowMin: number): Promise<boolean> {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO attempts (key, count, resets_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN resets_at < ?3 THEN 1 ELSE count + 1 END,
       resets_at = CASE WHEN resets_at < ?3 THEN ?2 ELSE resets_at END
     RETURNING count`,
  ).bind(key, now + windowMin * 60_000, now).first<{ count: number }>();
  return row!.count <= max;
}
export const clearTries = (env: Env, key: string) =>
  env.DB.prepare("DELETE FROM attempts WHERE key = ?").bind(key).run();

export const ipOf = (c: Context) => c.req.header("cf-connecting-ip") ?? "local";
