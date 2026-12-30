import { join } from 'node:path';
import { cached, CACHE_DIR, readJson, writeJson } from './cache.ts';

/**
 * Day-ahead (EPEX) uurprijzen via de publieke EnergyZero API.
 * Resultaat: 8760 uurprijzen in EUR/kWh excl. BTW, index = uur van het jaar in UTC.
 * Schrikkeldag 29 februari wordt overgeslagen zodat elk jaar dezelfde lengte heeft.
 */
export interface PriceYear {
  year: number;
  source: string;
  unit: string;
  prices: number[];
}

const HOURS = 8760;
const QUARTERS: Array<[string, string]> = [
  ['01-01', '03-31'],
  ['04-01', '06-30'],
  ['07-01', '09-30'],
  ['10-01', '12-31'],
];

export function hourOfYear(ts: number, year: number): number | null {
  const start = Date.UTC(year, 0, 1);
  let h = Math.floor((ts - start) / 3_600_000);
  const leap = year % 4 === 0;
  if (leap) {
    const feb29 = Date.UTC(year, 1, 29);
    const mar1 = Date.UTC(year, 2, 1);
    if (ts >= feb29 && ts < mar1) return null;
    if (ts >= mar1) h -= 24;
  }
  return h >= 0 && h < HOURS ? h : null;
}

async function fetchQuarter(year: number, from: string, till: string) {
  const url =
    'https://api.energyzero.nl/v1/energyprices' +
    `?fromDate=${year}-${from}T00:00:00.000Z&tillDate=${year}-${till}T23:59:59.999Z` +
    '&interval=4&usageType=1&inclBtw=false';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`EnergyZero ${res.status} voor ${year} ${from}`);
  const body = (await res.json()) as { Prices: Array<{ readingDate: string; price: number }> };
  return body.Prices;
}

export async function getPriceYear(year: number): Promise<PriceYear> {
  return cached(`prices-${year}.json`, async () => {
    const prices = new Array<number>(HOURS).fill(Number.NaN);
    for (const [from, till] of QUARTERS) {
      for (const p of await fetchQuarter(year, from, till)) {
        const h = hourOfYear(Date.parse(p.readingDate), year);
        if (h !== null) prices[h] = p.price;
      }
    }
    // Gaten (zomertijdwissel, ontbrekende uren) opvullen met het vorige uur.
    let last = prices.find((p) => !Number.isNaN(p)) ?? 0;
    for (let i = 0; i < HOURS; i++) {
      if (Number.isNaN(prices[i])) prices[i] = last;
      else last = prices[i];
    }
    return {
      year,
      source: 'EnergyZero (EPEX day-ahead NL)',
      unit: 'EUR/kWh excl. BTW',
      prices: prices.map((p) => Math.round(p * 1e5) / 1e5),
    };
  });
}

/**
 * "Laatste 12 maanden" als prijsjaar. Het model rekent met een kalenderjaar van 8760 uren; voor dit jaar
 * staan de echte uurprijzen van het afgelopen jaar in de uren van ROLLING_YEAR: wat in 2026 al geweest is
 * komt uit 2026 zelf, de rest van 2026 uit dezelfde dagen van 2025. Zo bevat het jaar nooit toekomstige
 * (verzonnen) prijzen en volgt de winter het huidige prijsniveau. Na 31 december 2026 is dit gewoon 2026.
 */
export const ROLLING_YEAR = 2026;
const DAY_MS = 86_400_000;
const ROLLING_TTL_MS = 12 * 3_600_000;
const CHUNK_DAYS = 14; // EnergyZero weigert sommige grotere bereiken met een 400

export interface PriceRolling extends PriceYear {
  /** Periode waarvan de uurprijzen echt gemeten zijn (ISO, UTC). */
  window: { from: string; till: string };
  fetchedAt: string;
}

async function fetchChunk(fromMs: number, tillMs: number) {
  const url =
    'https://api.energyzero.nl/v1/energyprices' +
    `?fromDate=${new Date(fromMs).toISOString()}&tillDate=${new Date(tillMs - 1).toISOString()}` +
    '&interval=4&usageType=1&inclBtw=false';
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`EnergyZero ${res.status}`);
      return ((await res.json()) as { Prices: Array<{ readingDate: string; price: number }> }).Prices;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function getPriceRolling(): Promise<PriceRolling> {
  const path = join(CACHE_DIR, 'prices-rolling.json');
  const hit = await readJson<PriceRolling>(path);
  if (hit && Date.now() - Date.parse(hit.fetchedAt) < ROLLING_TTL_MS) return hit;
  try {
    const yearEnd = Date.UTC(ROLLING_YEAR + 1, 0, 1);
    const till = Math.min(Math.floor(Date.now() / 3_600_000) * 3_600_000, yearEnd);
    const from = till - 365 * DAY_MS;
    const prices = new Array<number>(HOURS).fill(Number.NaN);
    for (let a = from; a < till; a += CHUNK_DAYS * DAY_MS) {
      for (const p of await fetchChunk(a, Math.min(a + CHUNK_DAYS * DAY_MS, till))) {
        const ts = Date.parse(p.readingDate);
        if (ts < from || ts >= till) continue;
        // Uren van het jaar ervoor schuiven precies 365 dagen op: 2025 en 2026 zijn geen schrikkeljaren.
        const h = hourOfYear(ts >= Date.UTC(ROLLING_YEAR, 0, 1) ? ts : ts + 365 * DAY_MS, ROLLING_YEAR);
        if (h !== null) prices[h] = p.price;
      }
    }
    const missing = prices.filter((p) => Number.isNaN(p)).length;
    if (missing > 72) throw new Error(`te veel ontbrekende uren (${missing}) in de laatste 12 maanden`);
    let last = prices.find((p) => !Number.isNaN(p)) ?? 0;
    for (let i = 0; i < HOURS; i++) {
      if (Number.isNaN(prices[i])) prices[i] = last;
      else last = prices[i];
    }
    const value: PriceRolling = {
      year: ROLLING_YEAR,
      source: 'EnergyZero (EPEX day-ahead NL), laatste 12 maanden',
      unit: 'EUR/kWh excl. BTW',
      prices: prices.map((p) => Math.round(p * 1e5) / 1e5),
      window: { from: new Date(from).toISOString(), till: new Date(till).toISOString() },
      fetchedAt: new Date().toISOString(),
    };
    await writeJson(path, value);
    return value;
  } catch (err) {
    if (hit) return hit; // liever een iets oudere set dan niets
    throw err;
  }
}

/** Uurprijzen van vandaag en (na ca. 13 uur) morgen, lokale tijd. Een uur gecachet in geheugen. */
let todayCache: { at: number; value: Array<{ t: string; price: number }> } | null = null;

export async function getPricesToday(): Promise<Array<{ t: string; price: number }>> {
  if (todayCache && Date.now() - todayCache.at < 3_600_000) return todayCache.value;
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const till = new Date(from.getTime() + 2 * 86_400_000 - 1);
  const url =
    'https://api.energyzero.nl/v1/energyprices' +
    `?fromDate=${from.toISOString()}&tillDate=${till.toISOString()}&interval=4&usageType=1&inclBtw=false`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`EnergyZero ${res.status}`);
  const body = (await res.json()) as { Prices: Array<{ readingDate: string; price: number }> };
  const value = body.Prices.map((p) => ({ t: p.readingDate, price: p.price }));
  todayCache = { at: Date.now(), value };
  return value;
}

/**
 * Uurprijzen (EUR/kWh excl. BTW) vanaf een tijdstip tot en met nu, om gemeten verbruik achteraf te beprijzen.
 * Per kalendermaand (UTC): afgesloten maanden staan op schijf, de lopende maand blijft een uur in het geheugen.
 */
const monthCache = new Map<string, { at: number; value: Array<[number, number]> }>();

export async function getPriceHours(from: number): Promise<Array<[number, number]>> {
  const now = Date.now();
  const first = new Date(Math.max(from, now - 400 * DAY_MS));
  const out: Array<[number, number]> = [];
  for (let y = first.getUTCFullYear(), m = first.getUTCMonth(); Date.UTC(y, m, 1) <= now; m === 11 ? (y++, (m = 0)) : m++) {
    const start = Date.UTC(y, m, 1);
    const end = Date.UTC(y, m + 1, 1);
    const load = async () => {
      const rows: Array<[number, number]> = [];
      for (let a = start; a < Math.min(end, now); a += CHUNK_DAYS * DAY_MS) {
        for (const p of await fetchChunk(a, Math.min(a + CHUNK_DAYS * DAY_MS, end))) {
          const t = Date.parse(p.readingDate);
          if (t >= start && t < end) rows.push([t, p.price]);
        }
      }
      return rows;
    };
    const key = `${y}-${String(m + 1).padStart(2, '0')}`;
    if (end + DAY_MS < now) out.push(...(await cached(`uurprijzen-${key}.json`, load)));
    else {
      let hit = monthCache.get(key);
      if (!hit || now - hit.at > 3_600_000) monthCache.set(key, (hit = { at: now, value: await load() }));
      out.push(...hit.value);
    }
  }
  return out.filter(([t]) => t >= from);
}
