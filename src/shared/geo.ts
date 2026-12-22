export type Place = { name: string; lat: number; lng: number; radiusM: number };
export type Kind = "in" | "out" | "unsure" | "blocked";

/** Fixes vaguer than this say nothing useful about a bubble this small. */
export const MAX_ACCURACY_M = 150;

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Inside, outside, or not sure. "Outside" needs the whole accuracy circle to be
 * outside the bubble, so GPS drift near the edge never ends a shift.
 * RossoTracker.swift and TrackerCore.java hold the same rule; keep all three in step.
 */
export function classify(distance: number, accuracy: number, radius: number): Exclude<Kind, "blocked"> {
  if (distance - accuracy > radius) return "out";
  if (accuracy > MAX_ACCURACY_M) return "unsure";
  return distance <= radius ? "in" : "unsure";
}

const inRange = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** Reads a position out of a Google Maps link, or plain "29.97, 31.48". */
export function parsePosition(text: string): { lat: number; lng: number } | null {
  let t = text;
  try {
    t = decodeURIComponent(text);
  } catch {
    /* keep the raw text */
  }
  const num = "(-?\\d{1,3}\\.\\d{3,})";
  const patterns = [
    new RegExp(`!3d${num}!4d${num}`), // the pin itself
    new RegExp(`[?&](?:q|query|ll|destination)=${num},\\s*\\+?${num}`),
    new RegExp(`@${num},${num}`), // only the map centre, so last of the link forms
    new RegExp(`^\\s*${num}\\s*[,\\s]\\s*${num}\\s*$`),
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (inRange(lat, lng)) return { lat, lng };
    }
  }
  return null;
}
