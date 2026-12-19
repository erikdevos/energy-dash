import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { adax } from './adax.ts';
import { DATA_DIR } from './cache.ts';

/*
 * Minuutverloop van de Adax-radiatoren door twee metingen te combineren:
 *  - de Adax-teller geeft per kwartier de hoeveelheid energie (cloud, loopt achter, maar telt alles op);
 *  - de P1-meter geeft per minuut en per fase het moment (de radiator is een puls op zijn eigen fase, maar die fase deelt hij
 *    met andere apparaten, zoals de boiler).
 * Het vermogen dat P1 meer ziet dan de rustige onderkant van de omgeving is een gewicht per minuut; de energie van Adax in dat
 * kwartier wordt over die minuten verdeeld. Zo klopt elk kwartier met Adax en komt het moment van P1.
 * Per ruimte zoeken we zelf welke fase het best bij de teller past; past geen enkele fase goed genoeg, dan verdelen we gelijkmatig.
 */

const TZ = 'Europe/Amsterdam';
const MIN = 60_000;
const QUARTER = 15 * MIN;
/** Minimale correlatie op kwartierniveau om de timing van P1 te vertrouwen. */
const MIN_R = 0.5;
const MIN_QUARTERS = 30;

export type MinuteSource = 'f' | 'a' | 'p' | '-';

export interface AdaxMinutes {
  /** lokale dag (jjjj-mm-dd) en begin van die dag (ms), aantal minuten (1380, 1440 of 1500 op dagen met zomer- of wintertijd) */
  d: string;
  from: number;
  n: number;
  rooms: Array<{
    id: string;
    naam: string;
    /** fase waar de radiator het best bij past (1 tot 3), en hoe goed (correlatie op kwartierniveau), of null als dat niet te bepalen is */
    fase: number | null;
    r: number | null;
    /** gebruiken we de timing van P1 voor deze ruimte */
    timing: boolean;
    /** gemiddeld vermogen (W) per minuut, null = niet bekend */
    w: Array<number | null>;
    /** per minuut één teken: f = hoeveelheid Adax en moment P1, a = Adax gelijkmatig over het kwartier, p = alleen P1, - = niet bekend */
    src: string;
  }>;
}

const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function offsetAt(ms: number): number {
  const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - ms;
}
function localMidnight(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}
const addDays = (key: string, n: number) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

type Net = [number, number, number];

/** P1-minuutregels als Map van minuutnummer (sinds 1970) naar netto vermogen per fase (W). */
async function loadP1(keys: string[] | null): Promise<Map<number, Net>> {
  const out = new Map<number, Net>();
  const dir = join(DATA_DIR, 'p1', 'minuut');
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  } catch {
    return out;
  }
  if (keys) files = files.filter((f) => keys.includes(f.slice(0, 10)));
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

/**
 * Wat een fase meer vraagt dan zijn rustige onderkant: de laagste waarde binnen vier minuten (de radiator pulseert om de twee minuten,
 * dus de onderkant is wat de andere apparaten vragen), of bij weinig regels de 10e percentiel over een uur.
 */
function excessOf(p1: Map<number, Net>, phase: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [m, v] of p1) {
    const near: number[] = [];
    for (let k = m - 4; k <= m + 4; k++) {
      const x = p1.get(k);
      if (x) near.push(x[phase]);
    }
    let base: number | null = near.length >= 5 ? Math.min(...near) : null;
    if (base === null) {
      const wide: number[] = [];
      for (let k = m - 30; k <= m + 30; k++) {
        const x = p1.get(k);
        if (x) wide.push(x[phase]);
      }
      if (wide.length >= 8) {
        wide.sort((a, b) => a - b);
        base = wide[Math.floor(wide.length * 0.1)];
      }
    }
    if (base !== null) out.set(m, Math.max(0, v[phase] - base));
  }
  return out;
}

interface Calibration {
  fase: number | null;
  r: number | null;
  /** Wh van Adax per Wh die P1 meer ziet (de onderkant neemt altijd een deel weg) */
  k: number;
  capW: number;
}

let calibCache: { at: number; byRoom: Map<string, Calibration> } | null = null;

/** Per ruimte: welke fase hoort erbij, en hoe sterk. Op alle data tot nu toe, tien minuten bewaard. */
async function calibrate(): Promise<Map<string, Calibration>> {
  if (calibCache && Date.now() - calibCache.at < 10 * MIN) return calibCache.byRoom;
  const q = await adax.quarters();
  const p1 = await loadP1(null);
  const exc = [0, 1, 2].map((ph) => excessOf(p1, ph));
  const byRoom = new Map<string, Calibration>();
  for (const room of q.rooms) {
    let best: Calibration = { fase: null, r: null, k: 1, capW: 600 };
    let maxWh = 0;
    for (const v of room.wh) if (v !== null && v > maxWh) maxWh = v;
    const capW = Math.max(500, maxWh * 4); // een minuut gaat niet boven het hoogste kwartiergemiddelde uit
    for (let ph = 0; ph < 3; ph++) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < q.n; i++) {
        if (room.wh[i] === null) continue;
        const m0 = Math.round((q.from + i * QUARTER) / MIN);
        let s = 0;
        let c = 0;
        for (let k = 0; k < 15; k++) {
          const e = exc[ph].get(m0 + k);
          if (e !== undefined) {
            s += e;
            c++;
          }
        }
        if (c < 12) continue; // alleen kwartieren waarvan P1 bijna alle minuten heeft
        xs.push(((s / c) * 15) / 60);
        ys.push(room.wh[i] as number);
      }
      const n = xs.length;
      if (n < MIN_QUARTERS) continue;
      const mx = xs.reduce((a, b) => a + b, 0) / n;
      const my = ys.reduce((a, b) => a + b, 0) / n;
      let sxy = 0;
      let sxx = 0;
      let syy = 0;
      for (let i = 0; i < n; i++) {
        sxy += (xs[i] - mx) * (ys[i] - my);
        sxx += (xs[i] - mx) ** 2;
        syy += (ys[i] - my) ** 2;
      }
      const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
      if (best.r === null || r > best.r) best = { fase: ph, r, k: mx > 0 ? my / mx : 1, capW };
    }
    if (best.r === null) best.capW = capW;
    byRoom.set(room.id, best);
  }
  calibCache = { at: Date.now(), byRoom };
  return byRoom;
}

/** Verdeel `total` (Wh) over minuten naar gewicht, met een maximum per minuut (Wh); wat boven het maximum uitkomt gaat naar de rest. */
function spread(weights: number[], total: number, capWh: number): number[] {
  const out = weights.map(() => 0);
  let left = total;
  let open = weights.map((_, i) => i);
  for (let round = 0; round < 4 && left > 1e-9 && open.length; round++) {
    const sum = open.reduce((s, i) => s + weights[i], 0);
    if (sum <= 0) {
      for (const i of open) out[i] += left / open.length;
      return out;
    }
    const next: number[] = [];
    let used = 0;
    for (const i of open) {
      const add = (left * weights[i]) / sum;
      const room = capWh - out[i];
      if (add > room) {
        out[i] += room;
        used += room;
      } else {
        out[i] += add;
        used += add;
        next.push(i);
      }
    }
    left -= used;
    open = next;
  }
  return out;
}

export async function getAdaxMinutes(dayKey: string): Promise<AdaxMinutes | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;
  const start = localMidnight(dayKey);
  const end = localMidnight(addDays(dayKey, 1));
  const n = Math.round((end - start) / MIN);
  const [q, calib, p1] = await Promise.all([adax.quarters(), calibrate(), loadP1([addDays(dayKey, -1), dayKey, addDays(dayKey, 1)])]);
  const exc = [0, 1, 2].map((ph) => excessOf(p1, ph));
  const m0Day = Math.round(start / MIN);

  const rooms: AdaxMinutes['rooms'] = q.rooms.map((room) => {
    const c = calib.get(room.id) ?? { fase: null, r: null, k: 1, capW: 600 };
    const timing = c.fase !== null && c.r !== null && c.r >= MIN_R;
    const e = timing ? exc[c.fase as number] : null;
    const w: Array<number | null> = new Array(n).fill(null);
    const src: string[] = new Array(n).fill('-');
    const capWh = c.capW / 60;
    for (let qm = 0; qm < n; qm += 15) {
      const len = Math.min(15, n - qm);
      const qi = Math.round((start + qm * MIN - q.from) / QUARTER);
      const total = qi >= 0 && qi < q.n ? room.wh[qi] : null;
      // gewicht per minuut uit P1 (alleen minuten waarvan we de fase kennen)
      const raw: Array<number | null> = [];
      let covered = 0;
      let sum = 0;
      for (let k = 0; k < len; k++) {
        const x = e?.get(m0Day + qm + k);
        raw.push(x === undefined || x === null ? null : x);
        if (x !== undefined) {
          covered++;
          sum += x;
        }
      }
      if (total !== null) {
        if (timing && covered >= 5 && sum > 0 && total > 0) {
          const mean = sum / covered;
          const weights = raw.map((x) => x ?? mean);
          const wh = spread(weights, total * (len / 15), capWh);
          for (let k = 0; k < len; k++) {
            w[qm + k] = Math.round(wh[k] * 60);
            src[qm + k] = raw[k] === null ? 'a' : 'f';
          }
        } else {
          for (let k = 0; k < len; k++) {
            w[qm + k] = Math.round(total * 4);
            src[qm + k] = 'a';
          }
        }
      } else if (timing && covered > 0) {
        // geen Adax-teller voor dit kwartier: alleen P1, bijgesteld met de verhouding tussen de twee
        for (let k = 0; k < len; k++) {
          const x = raw[k];
          if (x === null) continue;
          w[qm + k] = Math.round(Math.min(c.capW, x * c.k));
          src[qm + k] = 'p';
        }
      }
    }
    return { id: room.id, naam: room.naam, fase: c.fase === null ? null : c.fase + 1, r: c.r === null ? null : Math.round(c.r * 100) / 100, timing, w, src: src.join('') };
  });
  return { d: dayKey, from: start, n, rooms };
}
