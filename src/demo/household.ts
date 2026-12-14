import { hourIndex, makePrices, makeSky, pvPerKwp, type Sky } from './climate';
import { DAY, HOUR, QUARTER, addDays, bump, clamp, dayKey, dayStart, hash01, local, monthStart, parseDay } from './util';

/*
 * Een verzonnen huishouden: gezin in een tussenwoning, 16 panelen op het zuiden, elektrische verwarming met een
 * airco erbij, een elektrische boiler. Verbruik en opwek worden per kwartier berekend uit het verzonnen weer;
 * alles daarboven (dagen, maanden, jaarnota's, de live meter) is een optelling daarvan, zodat het onderling klopt.
 */

export const HOUSE = {
  plaats: 'Utrecht',
  lat: 52.09,
  lon: 5.12,
  panelen: 16,
  wpPerPaneel: 405,
  hellingshoek: 35,
  orientatie: 'zuid',
  /** maximaal wisselstroomvermogen van de omvormer, W */
  omvormerW: 5000,
  /** eerste dag met metingen */
  start: '2024-01-01',
} as const;

export const KWP = (HOUSE.panelen * HOUSE.wpPerPaneel) / 1000;
/** Het weerjaar waaruit de hele demo put (de echte app noemt dit "de laatste 12 maanden"). */
export const WORLD_YEAR = 2026;

interface World {
  sky: Sky;
  pv: Float64Array;
  prices: number[];
}

let world: World | null = null;
export function getWorld(): World {
  if (!world) {
    const sky = makeSky(WORLD_YEAR * 31 + 7);
    world = { sky, pv: pvPerKwp(sky, HOUSE.lat, HOUSE.lon, HOUSE.hellingshoek, HOUSE.orientatie), prices: makePrices(WORLD_YEAR, sky) };
  }
  return world;
}

/** Het ene jaar is wat zonniger of kouder dan het andere: een vaste afwijking per maand. */
function monthFx(y: number, m: number): { pv: number; dT: number } {
  const k = y * 12 + m;
  return { pv: 0.93 + 0.14 * hash01(k, 11), dT: (hash01(k, 12) - 0.5) * 3 };
}

/** Buitentemperatuur (°C) op een tijdstip, met de afwijking van die maand. */
export function tempAt(ts: number): number {
  const l = local(ts);
  return getWorld().sky.tempC[hourIndex(ts)] + monthFx(l.y, l.m).dT;
}

export interface Quarter {
  /** kWh in dit kwartier */
  imp: number;
  exp: number;
  /** waarvan in het daltarief */
  impD: number;
  expD: number;
  /** opwek van de zonnepanelen en verbruik van het huis, kWh */
  pv: number;
  load: number;
  /** hoogste vermogen in het kwartier, W */
  pImp: number;
  pExp: number;
  /** verbruik van de elektrische verwarming, W (gemiddeld) */
  heatW: number;
  /** opwek en verbruik als gemiddeld vermogen, W */
  pvW: number;
  loadW: number;
}

const rd = (n: number, f = 1e3) => Math.round(n * f) / f;

/** Opwek van het hele dak (W, gemiddeld over het uur van dit tijdstip, gladgestreken tussen de uren). */
function pvWatts(ts: number, q: number): number {
  const w = getWorld();
  const idx = hourIndex(ts);
  const l = local(ts);
  const fx = monthFx(l.y, l.m);
  const pos = ((ts % HOUR) + QUARTER / 2) / HOUR; // 0..1 binnen het uur
  const at = (i: number) => (w.pv[clamp(i, 0, w.pv.length - 1)] ?? 0) * KWP * 1000;
  const smooth = pos < 0.5 ? at(idx - 1) * (0.5 - pos) + at(idx) * (0.5 + pos) : at(idx) * (1.5 - pos) + at(idx + 1) * (pos - 0.5);
  const c = w.sky.clear[idx];
  const flicker = 1 + (hash01(q, 1) - 0.5) * 2 * 0.9 * c * (1 - c) * 2;
  return clamp(smooth * fx.pv * flicker, 0, HOUSE.omvormerW);
}

const dayRnd = (y: number, m: number, d: number, k: number) => hash01(y * 400 + m * 32 + d, 100 + k);
const block = (hf: number, start: number, hours: number, watts: number) => (hf >= start && hf < start + hours ? watts : 0);

/** Verbruik van het huis (W) en daarvan de elektrische verwarming. */
function loadWatts(ts: number, q: number, tempC: number): { total: number; heat: number } {
  const l = local(ts);
  const hf = l.h + l.min / 60;
  const weekend = l.dow === 0 || l.dow === 6;
  let w = 175; // koelkast, vriezer, router, standby
  w += 250 * bump(hf, weekend ? 8.8 : 7.2, 0.9); // ontbijt, koffie, föhn
  w += (weekend ? 170 : 70) * bump(hf, 13, 3); // overdag thuis
  w += 540 * bump(hf, 18.3, 0.75); // koken
  w += 300 * bump(hf, 20.6, 1.6); // tv, verlichting, laptops
  w *= 0.82 + 0.36 * hash01(q, 2);

  // wasmachine en droger op een deel van de dagen, vaatwasser bijna elke avond
  const wash = dayRnd(l.y, l.m, l.d, 1) < (weekend ? 0.6 : 0.4);
  const t0 = 9 + 6 * dayRnd(l.y, l.m, l.d, 2);
  if (wash) w += block(hf, t0, 0.33, 1900) + block(hf, t0 + 0.33, 1.2, 280);
  if (wash && dayRnd(l.y, l.m, l.d, 3) < 0.5) w += block(hf, t0 + 1.8, 2.2, 800);
  if (dayRnd(l.y, l.m, l.d, 4) < 0.8) w += block(hf, 20.1 + 1.2 * dayRnd(l.y, l.m, l.d, 5), 0.8, 1050);

  // elektrische boiler: stilstandsverlies plus opwarmen na de ochtend- en avonddouche
  w += 40;
  if (dayRnd(l.y, l.m, l.d, 6) < 0.92) w += block(hf, 7.3, 0.7, 1150);
  if (dayRnd(l.y, l.m, l.d, 7) < 0.7) w += block(hf, 19.6, 0.7, 1150);

  // verwarming: kou, met een lagere thermostaat 's nachts
  const sched = hf < 6 || hf >= 23 ? 0.5 : hf < 8.5 ? 1.25 : hf < 17 ? (weekend ? 1 : 0.75) : 1.1;
  const heat = tempC < 17 ? clamp(46 * (17 - tempC) * sched * (0.9 + 0.2 * hash01(q, 3)), 0, 5200) : 0;
  return { total: w + heat, heat };
}

const isDal = (ts: number) => {
  const l = local(ts);
  return l.dow === 0 || l.dow === 6 || l.h >= 23 || l.h < 7;
};

const cache = new Map<number, Quarter>();

/** Alles wat de meter in één kwartier ziet. `q` = aantal kwartieren sinds 1970 (UTC). */
export function quarter(q: number): Quarter {
  const hit = cache.get(q);
  if (hit) return hit;
  const ts = q * QUARTER;
  const l = local(ts);
  const w = getWorld();
  const tempC = w.sky.tempC[hourIndex(ts)] + monthFx(l.y, l.m).dT;
  const pvW = pvWatts(ts, q);
  const { total, heat } = loadWatts(ts, q, tempC);
  const net = total - pvW;
  // binnen een kwartier schommelen vraag en aanbod, dus vlak bij nul gaat er tegelijk af en terug
  const mix = 0.1 * Math.min(total, pvW) * hash01(q, 4);
  const imp = rd((Math.max(0, net) + mix) / 4000);
  const exp = rd((Math.max(0, -net) + mix) / 4000);
  const dal = isDal(ts);
  const r: Quarter = {
    imp,
    exp,
    impD: dal ? imp : 0,
    expD: dal ? exp : 0,
    pv: rd(pvW / 4000),
    load: rd(total / 4000),
    pImp: imp > 0 ? Math.round(Math.max(0, net) * (1.1 + 0.6 * hash01(q, 5)) + 120 * hash01(q, 6)) : 0,
    pExp: exp > 0 ? Math.round(Math.max(0, -net) * (1.05 + 0.3 * hash01(q, 7))) : 0,
    heatW: heat,
    pvW,
    loadW: total,
  };
  if (cache.size > 40_000) cache.clear();
  cache.set(q, r);
  return r;
}

export interface Totals {
  imp: number;
  exp: number;
  impD: number;
  expD: number;
  pv: number;
  load: number;
  heat: number;
}

export const emptyTotals = (): Totals => ({ imp: 0, exp: 0, impD: 0, expD: 0, pv: 0, load: 0, heat: 0 });

export function add(t: Totals, x: Quarter) {
  t.imp += x.imp;
  t.exp += x.exp;
  t.impD += x.impD;
  t.expD += x.expD;
  t.pv += x.pv;
  t.load += x.load;
  t.heat += (x.heatW * 0.25) / 1000;
}

/** Optelling van alle kwartieren van `from` (inclusief) tot `till` (exclusief), beide UTC-tijdstippen. */
export function sumRange(from: number, till: number): Totals {
  const t = emptyTotals();
  for (let q = Math.ceil(from / QUARTER); q * QUARTER < till; q++) add(t, quarter(q));
  return t;
}

const dayCache = new Map<number, Totals>();
/** Totalen van één dag (lokale middernacht tot middernacht). Afgesloten dagen worden onthouden. */
export function dayTotals(dayStartTs: number, now = Date.now()): Totals {
  const end = addDays(dayStartTs, 1);
  if (end <= now) {
    let t = dayCache.get(dayStartTs);
    if (!t) {
      t = sumRange(dayStartTs, end);
      dayCache.set(dayStartTs, t);
    }
    return t;
  }
  return sumRange(dayStartTs, Math.min(end, now));
}

export interface MonthTotals extends Totals {
  /** 'jjjj-mm' */
  m: string;
  y: number;
  mo: number;
  /** de maand loopt nog */
  partial: boolean;
  /** aantal dagen dat meetelt */
  days: number;
}

/** Alle maanden vanaf de start van de metingen t/m de lopende maand. */
export function months(now = Date.now()): MonthTotals[] {
  const out: MonthTotals[] = [];
  const [sy, sm] = HOUSE.start.split('-').map(Number);
  const cur = local(now);
  for (let y = sy, m = sm - 1; y < cur.y || (y === cur.y && m <= cur.m); m === 11 ? (y++, (m = 0)) : m++) {
    const from = monthStart(y, m);
    const next = m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1);
    const t = emptyTotals();
    let days = 0;
    for (let d = from; d < next && d < now; d = addDays(d, 1)) {
      const x = dayTotals(d, now);
      for (const k of Object.keys(t) as Array<keyof Totals>) t[k] += x[k];
      days++;
    }
    out.push({ ...t, m: `${y}-${String(m + 1).padStart(2, '0')}`, y, mo: m, partial: next > now, days });
  }
  return out;
}

export const startTs = () => parseDay(HOUSE.start);
export { DAY, dayKey, dayStart, addDays };
