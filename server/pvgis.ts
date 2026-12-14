import { join } from 'node:path';
import { CACHE_DIR, DATA_DIR, cached, readJson, writeJson } from './cache.ts';
import { hourOfYear, ROLLING_YEAR } from './prices.ts';

/**
 * Uurlijkse zonne-opwek per kWp en buitentemperatuur via PVGIS (EU JRC).
 * PVGIS rekent met echte satellietmetingen (SARAH3) voor het gekozen jaar.
 */
export interface WeatherYear {
  year: number;
  source: string;
  lat: number;
  lon: number;
  angle: number;
  orientation: string;
  /** kWh per kWp per uur (UTC-index, 8760) */
  pvPerKwp: number[];
  /** buitentemperatuur op 2 m in graden Celsius */
  tempC: number[];
}

export interface PvQuery {
  lat: number;
  lon: number;
  angle: number;
  /** 'zuid' | 'oost-west' | azimut in graden (0 = zuid, -90 = oost, 90 = west) */
  orientation: string;
  year: number;
}

const HOURS = 8760;

async function fetchSeries(q: PvQuery, aspect: number) {
  const url =
    'https://re.jrc.ec.europa.eu/api/v5_3/seriescalc' +
    `?lat=${q.lat}&lon=${q.lon}&peakpower=1&loss=14&angle=${q.angle}&aspect=${aspect}` +
    `&pvcalculation=1&startyear=${q.year}&endyear=${q.year}&outputformat=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`PVGIS ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as {
    outputs: { hourly: Array<{ time: string; P: number; T2m: number }> };
  };
  const pv = new Array<number>(HOURS).fill(0);
  const temp = new Array<number>(HOURS).fill(10);
  for (const row of body.outputs.hourly) {
    const t = row.time; // 'YYYYMMDD:HHMM' in UTC
    const ts = Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(9, 11));
    const h = hourOfYear(ts, q.year);
    if (h === null) continue;
    pv[h] = row.P / 1000; // W bij 1 kWp gedurende een uur -> kWh
    temp[h] = row.T2m;
  }
  return { pv, temp };
}

function aspects(orientation: string): number[] {
  if (orientation === 'zuid') return [0];
  if (orientation === 'oost-west') return [-90, 90];
  const deg = Number(orientation);
  return Number.isFinite(deg) ? [deg] : [0];
}

export async function getWeatherYear(q: PvQuery): Promise<WeatherYear> {
  const key = `pvgis-${q.year}-${q.lat}-${q.lon}-${q.angle}-${q.orientation}.json`;
  return cached(key, async () => {
    const list = aspects(q.orientation);
    const series = [];
    for (const a of list) series.push(await fetchSeries(q, a));
    const pvPerKwp = new Array<number>(HOURS).fill(0);
    for (const s of series) for (let i = 0; i < HOURS; i++) pvPerKwp[i] += s.pv[i] / list.length;
    return {
      year: q.year,
      source: 'PVGIS 5.3 (SARAH3/ERA5), 14% systeemverlies',
      lat: q.lat,
      lon: q.lon,
      angle: q.angle,
      orientation: q.orientation,
      pvPerKwp: pvPerKwp.map((v) => Math.round(v * 1e5) / 1e5),
      tempC: series[0].temp.map((v) => Math.round(v * 10) / 10),
    };
  });
}

/*
 * "Laatste 12 maanden" als weerjaar: het echte weer van het afgelopen jaar van Open-Meteo (ERA5-archief, de laatste
 * dagen uit de verwachting-API), per uur: temperatuur en zonnestraling op het schuine vlak van jouw dak.
 * PVGIS (SARAH3) loopt maar tot en met 2023, dus voor recent weer is dit de bron. Net als bij de prijzen staan de
 * uren in een kalenderjaar van 8760 uur (ROLLING_YEAR): wat dit jaar al geweest is komt uit dit jaar zelf, de rest
 * uit dezelfde dagen een jaar eerder. Zo past het weer precies bij de prijsset en bij de gemeten maanden.
 */
const DAY_MS = 86_400_000;
const ROLLING_TTL_MS = 12 * 3_600_000;

/** Maand (0-11) van een uur in het rollende kalenderjaar (8760 uur, geen schrikkeljaar). */
const MONTH_START_HOUR = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365].map((d) => d * 24);
function monthOfHour(h: number): number {
  let m = 11;
  while (MONTH_START_HOUR[m] > h) m--;
  return m;
}

export interface WeatherRolling extends WeatherYear {
  /** Periode waarvan het weer echt gemeten is (ISO, UTC). */
  window: { from: string; till: string };
  fetchedAt: string;
  /** Per maand (jan..dec): gemeten opbrengst van de omvormer gedeeld door de berekende opbrengst. Al verwerkt in pvPerKwp; ontbreekt zonder SolarEdge-data. */
  pvMonthFactor?: number[];
}

interface OmRows {
  time: string[];
  temperature_2m: Array<number | null>;
  global_tilted_irradiance: Array<number | null>;
}

async function fetchOm(url: string): Promise<OmRows> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
      return ((await res.json()) as { hourly: OmRows }).hourly;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Eén dakrichting: per uur-label (UTC) temperatuur en straling op het schuine vlak. */
async function fetchRollingAspect(q: Omit<PvQuery, 'year'>, aspect: number, from: number, till: number) {
  const vars = `hourly=temperature_2m,global_tilted_irradiance&tilt=${q.angle}&azimuth=${aspect}&timezone=UTC`;
  const at = `latitude=${q.lat.toFixed(2)}&longitude=${q.lon.toFixed(2)}`;
  const recentFrom = Date.now() - 8 * DAY_MS;
  const byLabel = new Map<number, [number, number]>();
  const add = (r: OmRows) => r.time.forEach((t, i) => byLabel.set(Date.parse(`${t}:00Z`), [r.temperature_2m[i] ?? NaN, r.global_tilted_irradiance[i] ?? NaN]));
  // eerst de verwachting-API (laatste dagen), daarna het archief eroverheen: het archief gaat voor
  add(await fetchOm(`https://api.open-meteo.com/v1/forecast?${at}&past_days=8&forecast_days=1&${vars}`));
  if (from < recentFrom) add(await fetchOm(`https://archive-api.open-meteo.com/v1/archive?${at}&start_date=${isoDay(from)}&end_date=${isoDay(recentFrom - DAY_MS)}&${vars}`));
  // Open-Meteo geeft straling als gemiddelde over het voorgaande uur (gecontroleerd: de dagpiek ligt op label 12 UTC).
  // Het model rekent per uur dat begint op `s`: straling = label s+1 uur, temperatuur = label s.
  const temp = new Array<number>(HOURS).fill(Number.NaN);
  const gti = new Array<number>(HOURS).fill(Number.NaN);
  for (let s = from; s < till; s += 3_600_000) {
    const h = hourOfYear(s >= Date.UTC(ROLLING_YEAR, 0, 1) ? s : s + 365 * DAY_MS, ROLLING_YEAR);
    if (h === null) continue;
    const a = byLabel.get(s);
    const b = byLabel.get(s + 3_600_000);
    if (a && !Number.isNaN(a[0])) temp[h] = a[0];
    if (b && !Number.isNaN(b[1])) gti[h] = b[1];
  }
  return { temp, gti };
}

/**
 * De berekende opbrengst (straling x vaste verliezen) wijkt per seizoen af van wat je omvormer echt levert: in de
 * winter ongeveer de helft (schaduw van de rijen, sneeuw, lage zon), in de zomer ruim 90%. Een vaste factor kan dat
 * niet vangen. Daarom schalen we per maand de berekende opbrengst naar je echte SolarEdge-dagopbrengst over precies
 * dezelfde dagen. De uurvorm blijft die van het echte weer; alleen het niveau per maand komt uit je metingen.
 */
async function measuredMonthFactors(pvPerKwp: number[], slots: Array<[number, number]>): Promise<number[] | null> {
  const days = await readJson<{ v: Array<[string, number | null]> }>(join(DATA_DIR, 'solaredge-days.json'));
  const nota = await readJson<{ installatie?: { panelen?: number; wpPerPaneel?: number } }>(join(DATA_DIR, 'jaarnotas.json'));
  const kwp = ((nota?.installatie?.panelen ?? 0) * (nota?.installatie?.wpPerPaneel ?? 0)) / 1000;
  if (!days || kwp <= 0) return null;
  const measured = new Map(days.v.filter((x): x is [string, number] => x[1] !== null));
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' });
  // berekende opbrengst per lokale dag, alleen voor dagen die helemaal in het venster vallen
  const model = new Map<string, number>();
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const [s, h] of slots) {
    const day = fmt.format(s);
    model.set(day, (model.get(day) ?? 0) + pvPerKwp[h] * kwp);
    first.set(day, Math.min(first.get(day) ?? s, s));
    last.set(day, Math.max(last.get(day) ?? s, s));
  }
  const sumM = new Array<number>(12).fill(0);
  const sumC = new Array<number>(12).fill(0);
  const n = new Array<number>(12).fill(0);
  for (const [day, calc] of model) {
    const m = measured.get(day);
    // dagen die maar half in het venster vallen (begin en eind) tellen niet mee
    if (m === undefined || last.get(day)! - first.get(day)! < 23 * 3_600_000) continue;
    const mi = Number(day.slice(5, 7)) - 1;
    sumM[mi] += m;
    sumC[mi] += calc;
    n[mi]++;
  }
  if (n.some((c) => c < 10)) return null; // te weinig dagen om een maand te corrigeren
  return sumM.map((m, i) => Math.min(1.3, Math.max(0.2, m / sumC[i])));
}

export async function getWeatherRolling(q: Omit<PvQuery, 'year'>): Promise<WeatherRolling> {
  const name = `weather-rolling-${q.lat}-${q.lon}-${q.angle}-${q.orientation}.json`;
  if (!/^[\w.-]+$/.test(name)) throw new Error('ongeldige cachenaam');
  const path = join(CACHE_DIR, name);
  const hit = await readJson<WeatherRolling>(path);
  if (hit && Date.now() - Date.parse(hit.fetchedAt) < ROLLING_TTL_MS) return hit;
  try {
    const till = Math.min(Math.floor(Date.now() / 3_600_000) * 3_600_000, Date.UTC(ROLLING_YEAR + 1, 0, 1));
    const from = till - 365 * DAY_MS;
    const list = aspects(q.orientation);
    const series = [];
    for (const a of list) series.push(await fetchRollingAspect(q, a, from, till));
    const temp = series[0].temp;
    const missing = temp.filter((v) => Number.isNaN(v)).length;
    if (missing > 72) throw new Error(`te veel ontbrekende uren (${missing}) in het weer van de laatste 12 maanden`);
    // gaten: temperatuur van het uur ervoor, straling van hetzelfde uur de dag ervoor
    for (const s of series) {
      for (let i = 0; i < HOURS; i++) {
        if (Number.isNaN(s.temp[i])) s.temp[i] = i > 0 ? s.temp[i - 1] : 10;
        if (Number.isNaN(s.gti[i])) s.gti[i] = i >= 24 ? s.gti[i - 24] : 0;
      }
    }
    // zelfde rekenwijze als PVGIS: celtemperatuur = lucht + 0,035 x straling, -0,44%/K, 14% systeemverlies
    const pvPerKwp = new Array<number>(HOURS).fill(0);
    for (const s of series) {
      for (let i = 0; i < HOURS; i++) {
        const g = Math.max(0, s.gti[i]);
        const cell = s.temp[i] + 0.035 * g;
        pvPerKwp[i] += (g / 1000) * Math.max(0, 1 - 0.0044 * (cell - 25)) * 0.86 / list.length;
      }
    }
    const slots: Array<[number, number]> = [];
    for (let s = from; s < till; s += 3_600_000) {
      const h = hourOfYear(s >= Date.UTC(ROLLING_YEAR, 0, 1) ? s : s + 365 * DAY_MS, ROLLING_YEAR);
      if (h !== null) slots.push([s, h]);
    }
    const factors = await measuredMonthFactors(pvPerKwp, slots);
    if (factors) {
      for (let i = 0; i < HOURS; i++) pvPerKwp[i] *= factors[monthOfHour(i)];
    }
    const value: WeatherRolling = {
      year: ROLLING_YEAR,
      source: `Open-Meteo (ERA5), echt weer van de laatste 12 maanden${factors ? ', opbrengst per maand bijgesteld op je SolarEdge-metingen' : ''}`,
      lat: q.lat,
      lon: q.lon,
      angle: q.angle,
      orientation: q.orientation,
      pvPerKwp: pvPerKwp.map((v) => Math.round(v * 1e5) / 1e5),
      tempC: temp.map((v) => Math.round(v * 10) / 10),
      window: { from: new Date(from).toISOString(), till: new Date(till).toISOString() },
      fetchedAt: new Date().toISOString(),
      ...(factors ? { pvMonthFactor: factors.map((f) => Math.round(f * 1000) / 1000) } : {}),
    };
    await writeJson(path, value);
    return value;
  } catch (err) {
    if (hit) return hit; // liever een iets oudere set dan niets
    throw err;
  }
}

/**
 * Echt weer van een voltooid kalenderjaar (Open-Meteo archief), in dezelfde vorm en met dezelfde opbrengstberekening
 * als het rolling-jaar. Bedoeld om het model aan eerdere jaren te toetsen. Een voltooid jaar verandert niet meer,
 * dus de cache blijft staan.
 */
export async function getWeatherOmYear(q: Omit<PvQuery, 'year'>, year: number): Promise<WeatherYear> {
  if (!Number.isInteger(year) || year < 2000 || year >= new Date().getUTCFullYear()) throw new Error('alleen voltooide kalenderjaren');
  const name = `weather-om-${year}-${q.lat}-${q.lon}-${q.angle}-${q.orientation}.json`;
  if (!/^[\w.-]+$/.test(name)) throw new Error('ongeldige cachenaam');
  const path = join(CACHE_DIR, name);
  const hit = await readJson<WeatherYear>(path);
  if (hit) return hit;
  const list = aspects(q.orientation);
  const at = `latitude=${q.lat.toFixed(2)}&longitude=${q.lon.toFixed(2)}`;
  const series: Array<{ temp: number[]; gti: number[] }> = [];
  for (const a of list) {
    const vars = `hourly=temperature_2m,global_tilted_irradiance&tilt=${q.angle}&azimuth=${a}&timezone=UTC`;
    const r = await fetchOm(`https://archive-api.open-meteo.com/v1/archive?${at}&start_date=${year}-01-01&end_date=${year + 1}-01-01&${vars}`);
    const byLabel = new Map<number, [number, number]>();
    r.time.forEach((t, i) => byLabel.set(Date.parse(`${t}:00Z`), [r.temperature_2m[i] ?? NaN, r.global_tilted_irradiance[i] ?? NaN]));
    const temp = new Array<number>(HOURS).fill(Number.NaN);
    const gti = new Array<number>(HOURS).fill(Number.NaN);
    for (let s = Date.UTC(year, 0, 1); s < Date.UTC(year + 1, 0, 1); s += 3_600_000) {
      const h = hourOfYear(s, year);
      if (h === null) continue;
      const x = byLabel.get(s);
      const y = byLabel.get(s + 3_600_000);
      if (x && !Number.isNaN(x[0])) temp[h] = x[0];
      if (y && !Number.isNaN(y[1])) gti[h] = y[1]; // straling is het gemiddelde over het voorgaande uur
    }
    series.push({ temp, gti });
  }
  const missing = series[0].temp.filter((v) => Number.isNaN(v)).length;
  if (missing > 72) throw new Error(`te veel ontbrekende uren (${missing}) in ${year}`);
  for (const s of series) {
    for (let i = 0; i < HOURS; i++) {
      if (Number.isNaN(s.temp[i])) s.temp[i] = i > 0 ? s.temp[i - 1] : 10;
      if (Number.isNaN(s.gti[i])) s.gti[i] = i >= 24 ? s.gti[i - 24] : 0;
    }
  }
  const pvPerKwp = new Array<number>(HOURS).fill(0);
  for (const s of series) {
    for (let i = 0; i < HOURS; i++) {
      const g = Math.max(0, s.gti[i]);
      const cell = s.temp[i] + 0.035 * g;
      pvPerKwp[i] += (g / 1000) * Math.max(0, 1 - 0.0044 * (cell - 25)) * 0.86 / list.length;
    }
  }
  const slots: Array<[number, number]> = [];
  for (let s = Date.UTC(year, 0, 1); s < Date.UTC(year + 1, 0, 1); s += 3_600_000) {
    const h = hourOfYear(s, year);
    if (h !== null) slots.push([s, h]);
  }
  const factors = await measuredMonthFactors(pvPerKwp, slots);
  if (factors) for (let i = 0; i < HOURS; i++) pvPerKwp[i] *= factors[monthOfHour(i)];
  const value: WeatherYear = {
    year,
    source: `Open-Meteo (ERA5), echt weer van ${year}${factors ? ', opbrengst per maand bijgesteld op je SolarEdge-metingen' : ''}`,
    lat: q.lat,
    lon: q.lon,
    angle: q.angle,
    orientation: q.orientation,
    pvPerKwp: pvPerKwp.map((v) => Math.round(v * 1e5) / 1e5),
    tempC: series[0].temp.map((v) => Math.round(v * 10) / 10),
  };
  await writeJson(path, value);
  return value;
}
