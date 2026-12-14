/*
 * Hulpfuncties voor de demo-modus: deterministisch "toeval" en Nederlandse klok- en datumrekening.
 * Alles is puur: dezelfde invoer geeft altijd dezelfde uitkomst, dus de demo ziet er bij elk bezoek hetzelfde uit.
 */

export const HOUR = 3_600_000;
export const DAY = 86_400_000;
export const QUARTER = 900_000;

/** Seedbare generator (mulberry32): een reeks getallen in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normaal verdeeld getal (gemiddelde 0, spreiding 1) uit een generator. */
export function gauss(rnd: () => number): number {
  const u = Math.max(rnd(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

/** Hash van één of twee gehele getallen naar [0, 1); handig voor ruis die per kwartier of per dag vastligt. */
export function hash01(a: number, b = 0): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const bump = (x: number, mu: number, sigma: number) => Math.exp(-0.5 * ((x - mu) / sigma) ** 2);
export const pad = (n: number) => String(n).padStart(2, '0');

// ---------- Nederlandse tijd (CET/CEST) zonder Intl, zodat het ook voor honderdduizenden kwartieren snel blijft ----------

const dst = new Map<number, [number, number]>();
function lastSunday(year: number, month: number): number {
  const last = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1);
}

/** Uren verschil met UTC in Nederland: 2 in de zomertijd (laatste zondag van maart t/m oktober), anders 1. */
export function offsetHours(ts: number): 1 | 2 {
  const y = new Date(ts).getUTCFullYear();
  let r = dst.get(y);
  if (!r) {
    r = [lastSunday(y, 2), lastSunday(y, 9)];
    dst.set(y, r);
  }
  return ts >= r[0] && ts < r[1] ? 2 : 1;
}

export interface Local {
  y: number;
  /** 0-11 */
  m: number;
  d: number;
  h: number;
  min: number;
  /** 0 = zondag */
  dow: number;
}

export function local(ts: number): Local {
  const t = new Date(ts + offsetHours(ts) * HOUR);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), min: t.getUTCMinutes(), dow: t.getUTCDay() };
}

/** Datum als jjjj-mm-dd in Nederlandse tijd. */
export function dayKey(ts: number): string {
  const l = local(ts);
  return `${l.y}-${pad(l.m + 1)}-${pad(l.d)}`;
}

/** Tijdstip (UTC) van middernacht, Nederlandse tijd, op de dag waarin ts valt. */
export function dayStart(ts: number): number {
  const l = local(ts);
  const utc = Date.UTC(l.y, l.m, l.d);
  return utc - offsetHours(utc - 2 * HOUR) * HOUR;
}

/** Middernacht van de dag `n` dagen na (of voor) de dag van ts. */
export const addDays = (ts: number, n: number): number => dayStart(dayStart(ts) + n * DAY + 12 * HOUR);

/** Begin van de maand (jaar, 0-11), Nederlandse tijd. */
export function monthStart(y: number, m: number): number {
  return dayStart(Date.UTC(y, m, 1, 12));
}

/** Datum jjjj-mm-dd naar de middernacht (UTC-tijdstip) van die dag in Nederland. */
export function parseDay(key: string): number {
  return dayStart(Date.parse(`${key}T12:00:00Z`));
}
