import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from './cache.ts';

/*
 * Energieschatting van een droogbeurt uit de P1-meter. De Electrolux-API geeft geen energie of vermogen, dus dit is een
 * schatting en geen meting: het vermogen dat de beste fase tijdens de beurt meer toont dan in de rustige minuten ervoor en
 * erna. Radiatoren, boiler en inductieplaat op dezelfde fase maken dat onzuiver; de kwaliteit staat erbij.
 */

const MIN = 60_000;
/** Rustige minuten vóór en na de beurt waaruit we de ondergrens halen, en de marge tot de beurt zelf. */
const BASE_SPAN = 30;
const BASE_GAP = 2;
const MIN_BASE = 10;

export type Net = [number, number, number];
/** P1-minuutregels als Map van minuutnummer (sinds 1970) naar netto vermogen per fase (W): afname minus teruglevering. */
export type P1Minutes = Map<number, Net>;

/** Leest de P1-minuutbestanden die een tijdvak raken (met een dag marge, in UTC en lokale dagnamen samen). */
export async function loadP1Range(fromMs: number, toMs: number): Promise<P1Minutes> {
  const out: P1Minutes = new Map();
  const dir = join(DATA_DIR, 'p1', 'minuut');
  const want = new Set<string>();
  for (let t = fromMs - 36 * 3_600_000; t <= toMs + 36 * 3_600_000; t += 86_400_000) want.add(new Date(t).toISOString().slice(0, 10));
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && want.has(f.slice(0, 10))).sort();
  } catch {
    return out;
  }
  for (const f of files) {
    for (const line of (await readFile(join(dir, f), 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      try {
        const a = JSON.parse(line) as number[];
        out.set(Math.round(a[0] / 60), [a[2] - a[5], a[3] - a[6], a[4] - a[7]]);
      } catch {
        /* overslaan */
      }
    }
  }
  return out;
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export interface Estimate {
  /** fase (1 tot 3) waarop de droger het sterkst te zien is, en het gemiddelde extra vermogen (W) */
  fase: number;
  avgW: number;
  kwh: number;
  /** goed = bijna alle minuten gemeten en een duidelijk verschil; ruw = minder dekking of een kleiner verschil */
  q: 'goed' | 'ruw';
}

/** Ondergrens (W) per fase uit de rustige minuten vóór een tijdvak (en erna, als to is gegeven); null als er te weinig minuten zijn. */
export function baseline(p1: P1Minutes, from: number, to: number | null): Array<number | null> {
  return [0, 1, 2].map((f) => {
    const vals: number[] = [];
    for (let m = from - BASE_SPAN; m < from - BASE_GAP; m++) {
      const v = p1.get(m);
      if (v) vals.push(v[f]);
    }
    if (to !== null) {
      for (let m = to + BASE_GAP; m < to + BASE_GAP + BASE_SPAN; m++) {
        const v = p1.get(m);
        if (v) vals.push(v[f]);
      }
    }
    return vals.length >= MIN_BASE ? median(vals) : null;
  });
}

/** Schat een beëindigde beurt; null als de P1-meting te dun is of er geen duidelijk verschil te zien is. */
export function estimateCycle(p1: P1Minutes, startMs: number, endMs: number): Estimate | null {
  const s = Math.floor(startMs / MIN);
  const e = Math.max(s + 1, Math.ceil(endMs / MIN));
  const base = baseline(p1, s, e);
  let best: { fase: number; avg: number; cov: number } | null = null;
  for (let f = 0; f < 3; f++) {
    const b = base[f];
    if (b === null) continue;
    const vals: number[] = [];
    for (let m = s; m < e; m++) {
      const v = p1.get(m);
      if (v) vals.push(v[f]);
    }
    if (vals.length < 3) continue;
    const avg = mean(vals) - b;
    if (!best || avg > best.avg) best = { fase: f + 1, avg, cov: vals.length / (e - s) };
  }
  if (!best || best.cov < 0.6 || best.avg < 300) return null;
  const q = best.cov >= 0.9 && best.avg >= 600 ? 'goed' : 'ruw';
  return { fase: best.fase, avgW: Math.round(best.avg), kwh: Math.round(((best.avg * (e - s)) / 60 / 1000) * 100) / 100, q };
}

/**
 * Live schatting tijdens een beurt: het gemiddelde van de laatste drie minuten op de fase met het grootste verschil, min de
 * ondergrens van vóór de beurt. Null zolang er te weinig minuten of geen ondergrens is.
 */
export function liveWatts(p1: P1Minutes, startMs: number, nowMs: number): { w: number; fase: number } | null {
  const s = Math.floor(startMs / MIN);
  const n = Math.floor(nowMs / MIN);
  const base = baseline(p1, s, null);
  let best: { fase: number; w: number } | null = null;
  for (let f = 0; f < 3; f++) {
    const b = base[f];
    if (b === null) continue;
    const recent: number[] = [];
    for (let m = n - 3; m <= n; m++) {
      const v = p1.get(m);
      if (v) recent.push(v[f]);
    }
    if (recent.length < 2) continue;
    const w = mean(recent) - b;
    if (!best || w > best.w) best = { fase: f + 1, w };
  }
  return best && best.w >= 100 ? { w: Math.round(best.w), fase: best.fase } : null;
}
