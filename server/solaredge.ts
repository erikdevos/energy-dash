import { chmod, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CACHE_DIR, DATA_DIR, readJson, writeJson } from './cache.ts';

/*
 * SolarEdge Monitoring API v2 (OAuth 2.0, Site Access): de echte opwek van de omvormer.
 * Eenmalig koppelen: developer.solaredge.com, app van het type Site Access (scope SITE_DATA), Client ID en
 * Client Secret in .env, dan de authorize-link openen (de kaart toont hem zodra er geen koppeling is).
 * SolarEdge stuurt je terug naar SOLAREDGE_REDIRECT_URI (standaard http://localhost:5173/) met ?code=...&site_id=...;
 * de pagina geeft die door aan POST /api/solar/connect. Het token staat in data/solaredge-token.json (gitignored).
 *
 * Het gratis niveau geeft 2.000 credits per maand (1 per verzoek) en 10 per minuut. Daarom: vermogen van vandaag
 * elk half uur tussen 06:00 en 20:00 (levert ook de opbrengst van vandaag op), dagreeks (2 verzoeken) elke 6 uur, maandreeks
 * elke dag, en een harde stop op 1.700 verzoeken per maand. Tokens, sleutels en URL's komen nooit in foutmeldingen.
 */

export interface SolarData {
  configured: boolean;
  /** de eenmalige koppeling ontbreekt of is verlopen: open deze link om toestemming te geven */
  connectUrl?: string;
  error?: string;
  fetchedAt?: string;
  /** tijdstip van het laatste kwartier met een meting */
  lastUpdate?: string;
  /** vermogen nu in W (0 buiten de zonuren) */
  nowW?: number;
  /** opbrengst vandaag in kWh (som van de kwartiervermogens) */
  dayKwh?: number;
  /** opwek per dag (jjjj-mm-dd) en per maand (jjjj-mm), kWh */
  days?: Array<{ d: string; kwh: number }>;
  months?: Array<{ m: string; kwh: number }>;
}

const API = 'https://monitoringapi.solaredge.com/v2';
const CLIENT_ID = process.env.SOLAREDGE_CLIENT_ID?.trim() ?? '';
const CLIENT_SECRET = process.env.SOLAREDGE_CLIENT_SECRET?.trim() ?? '';
const REDIRECT = process.env.SOLAREDGE_REDIRECT_URI?.trim() || 'http://localhost:5173/';
const TOKEN_FILE = join(DATA_DIR, 'solaredge-token.json');
const DAYS_FILE = join(DATA_DIR, 'solaredge-days.json');
const QUARTERS_FILE = join(DATA_DIR, 'solaredge-kwartieren.json');
const CACHE_FILE = join(CACHE_DIR, 'solaredge.json');
const MONTHLY_BUDGET = 1700;
const TTL = { power: 30 * 60_000, days: 6 * 3600_000, months: 24 * 3600_000 };
const SUN_HOURS: [number, number] = [6, 20];
/** ouder dan dit is een vermogen niet meer "nu" (bijvoorbeeld als ophalen een tijd niet lukte) */
const NOW_MAX_AGE = 75 * 60_000;

interface Token {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  site_id: string;
  redirect_uri: string;
}

interface Stored {
  usage?: { month: string; calls: number };
  power?: { at: number; nowW: number; dayKwh: number; lastUpdate?: string; day: string };
  days?: { at: number; v: NonNullable<SolarData['days']> };
  months?: { at: number; v: NonNullable<SolarData['months']> };
  /** afgesloten jaren: verandert niet meer, dus één keer per jaar ophalen (voor het eerst: de hele historie sinds de installatie) */
  history?: { year: number; v: NonNullable<SolarData['months']> };
}

/** Archief met alle dagopbrengsten (kWh) sinds de installatie; `through` is de laatste dag die erin zit. */
interface DaysFile {
  through: string;
  v: Array<[string, number]>;
}

class NeedsConnect extends Error {}

let mem: Stored | null = null;
let busy: Promise<SolarData> | null = null;
let backfilling = false;
let backfillingQuarters = false;
let refreshing: Promise<Token> | null = null;
/** na een fout een kwartier niet opnieuw proberen, zodat een storing de credits niet leegtrekt */
let backoffUntil = 0;

const dayStr = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const hourNL = (ms: number) => Number(new Date(ms).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Amsterdam' })) % 24;
const kwh = (wh: number) => Math.round(wh) / 1000;

export function connectUrl(): string | undefined {
  if (!CLIENT_ID) return undefined;
  const q = new URLSearchParams({ client_id: CLIENT_ID, scope: 'SITE_DATA', redirect_uri: REDIRECT, state: 'energy-dash' });
  return `https://connect.solaredge.com/authorize?${q}`;
}

// ---------- tokens ----------

async function saveToken(t: Token) {
  const tmp = `${TOKEN_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(t), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, TOKEN_FILE);
}

async function tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in?: number }> {
  let res: Response;
  try {
    res = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('SolarEdge is niet bereikbaar');
  }
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (res.ok && j.access_token) return { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in };
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new NeedsConnect(j.error === 'invalid_client' ? 'Client ID of Client Secret in .env wordt geweigerd door SolarEdge' : 'De koppeling met SolarEdge is verlopen: geef opnieuw toestemming');
  }
  throw new Error(`SolarEdge-token vernieuwen mislukt (${res.status})`);
}

/** Eenmalig: de code uit de redirect inwisselen voor een token. */
export async function connect(code: string, siteId: string): Promise<void> {
  if (!/^[\w-]{8,200}$/.test(code) || !/^\d{1,12}$/.test(siteId)) throw new Error('ongeldige code of site-ID');
  if (!CLIENT_ID || !CLIENT_SECRET) throw new Error('SOLAREDGE_CLIENT_ID en SOLAREDGE_CLIENT_SECRET ontbreken in .env');
  const j = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT });
  await saveToken({ access_token: j.access_token, refresh_token: j.refresh_token ?? '', expires_at: Date.now() + (j.expires_in ?? 7200) * 1000, site_id: siteId, redirect_uri: REDIRECT });
  backoffUntil = 0;
}

async function accessToken(): Promise<Token> {
  const t = await readJson<Token>(TOKEN_FILE);
  if (!t?.refresh_token) throw new NeedsConnect('SolarEdge is nog niet gekoppeld');
  if (t.expires_at - 300_000 > Date.now()) return t;
  // SolarEdge draait het refresh-token bij elke vernieuwing om: het nieuwe paar meteen opslaan, en nooit twee vernieuwingen tegelijk.
  refreshing ??= (async () => {
    const j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    const next: Token = { ...t, access_token: j.access_token, refresh_token: j.refresh_token ?? t.refresh_token, expires_at: Date.now() + (j.expires_in ?? 7200) * 1000 };
    await saveToken(next);
    return next;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// ---------- data ----------

async function call<T>(st: Stored, path: string, params: Record<string, string>): Promise<T> {
  const month = dayStr(Date.now()).slice(0, 7);
  if (st.usage?.month !== month) st.usage = { month, calls: 0 };
  if (st.usage.calls >= MONTHLY_BUDGET) throw new Error(`Maandbudget van ${MONTHLY_BUDGET} SolarEdge-verzoeken bereikt; het gratis niveau staat er 2.000 toe`);
  const t = await accessToken();
  st.usage.calls++;
  let res: Response;
  try {
    res = await fetch(`${API}/sites/${t.site_id}${path}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('SolarEdge is niet bereikbaar');
  }
  if (res.status === 401) throw new NeedsConnect('SolarEdge weigert het token: geef opnieuw toestemming');
  if (res.status === 403) throw new Error('SolarEdge geeft geen toegang tot deze site of dit gegeven (403)');
  if (res.status === 429) throw new Error(res.headers.get('x-ratelimit-remaining-minute') === '0' ? 'SolarEdge: te veel verzoeken per minuut, even wachten' : 'SolarEdge: maandelijkse credits op (429)');
  if (!res.ok) {
    // de uitleg van SolarEdge erbij, zonder het nummer van de installatie
    const why = (await res.text().catch(() => '')).replaceAll(String(t.site_id), '<site>').replace(/\s+/g, ' ').slice(0, 300);
    throw new Error(`SolarEdge antwoordde met ${res.status}${why ? `: ${why}` : ''}`);
  }
  return (await res.json()) as T;
}

interface Series {
  values?: Array<{ timestamp: string; value: number | null }>;
}

/** SolarEdge staat voor kwartierwaarden hooguit 12 uur per verzoek toe (sinds december 2026; eerder was dat een week). */
const POWER_WINDOW_MS = 12 * 3_600_000;

/** Vermogen per kwartier over een periode, in blokken die SolarEdge toestaat. `pauseMs`: rust tussen de verzoeken. */
async function powerQuarters(st: Stored, from: number, to: number, pauseMs = 0): Promise<NonNullable<Series['values']>> {
  const seen = new Map<string, number | null>();
  for (let t = from; t < to; t += POWER_WINDOW_MS) {
    if (t > from && pauseMs) await sleep(pauseMs);
    const j = await call<Series>(st, '/power', { from: new Date(t).toISOString(), to: new Date(Math.min(t + POWER_WINDOW_MS, to)).toISOString(), resolution: 'QUARTER_HOUR' });
    // het kwartier op de grens kan in beide blokken staan
    for (const x of j.values ?? []) if (x.value !== null || !seen.has(x.timestamp)) seen.set(x.timestamp, x.value);
  }
  return [...seen].map(([timestamp, value]) => ({ timestamp, value }));
}

async function refresh(): Promise<SolarData> {
  const now = Date.now();
  const st: Stored = mem ?? (await readJson<Stored>(CACHE_FILE)) ?? {};
  mem = st;
  const today = dayStr(now);
  let error: string | undefined;
  let needsConnect = false;

  const step = async (due: boolean, run: () => Promise<void>) => {
    if (!due || now < backoffUntil || needsConnect) return;
    try {
      await run();
    } catch (e) {
      error = e instanceof Error ? e.message : 'onbekende fout';
      if (e instanceof NeedsConnect) needsConnect = true;
      backoffUntil = now + 15 * 60_000;
    }
  };

  const h = hourNL(now);
  const sun = h >= SUN_HOURS[0] && h < SUN_HOURS[1];
  const p = st.power;
  await step(sun && (!p || p.day !== today || now - p.at >= TTL.power), async () => {
    // vanaf 05:00: eerder komt de zon hier nooit op, en zo past de dag tot 17:00 in één verzoek
    const start = new Date(now);
    start.setHours(5, 0, 0, 0);
    const v = (await powerQuarters(st, start.getTime(), now)).filter((x) => x.value !== null) as Array<{ timestamp: string; value: number }>;
    const last = v[v.length - 1];
    const fresh = last && now - Date.parse(last.timestamp) < 40 * 60_000;
    st.power = { at: now, day: today, nowW: fresh ? Math.round(last.value) : 0, dayKwh: kwh(v.reduce((a, x) => a + x.value, 0) * 0.25), lastUpdate: last?.timestamp };
  });
  await step(!st.days || now - st.days.at >= TTL.days, async () => {
    // resolution=DAY kan hooguit een maand per verzoek: de laatste 30 dagen en de 30 dagen daarvoor (vergelijking met vorige maand)
    const win = (fromDays: number, toDays: number) => call<Series>(st, '/energy', { from: new Date(now - fromDays * 86_400_000).toISOString(), to: new Date(now - toDays * 86_400_000).toISOString(), resolution: 'DAY' });
    const both = [await win(60, 30), await win(30, 0)];
    const byDay = new Map<string, number>();
    for (const j of both) for (const x of j.values ?? []) if (x.value !== null) byDay.set(x.timestamp.slice(0, 10), kwh(x.value));
    st.days = { at: now, v: [...byDay].sort(([x], [y]) => (x < y ? -1 : 1)).map(([d, k]) => ({ d, kwh: k })) };
  });
  const year = Number(today.slice(0, 4));
  const monthly = (j: Series) => (j.values ?? []).filter((x) => x.value !== null).map((x) => ({ m: x.timestamp.slice(0, 7), kwh: kwh(x.value as number) }));
  await step(!st.history || st.history.year !== year, async () => {
    // resolution=MONTH kan hooguit 3 jaar per verzoek; SolarEdge bewaart alles sinds de installatie (bij jou vanaf aug 2021)
    const v: NonNullable<SolarData['months']> = [];
    for (let y = 2020; y < year; y += 3) {
      const j = await call<Series>(st, '/energy', { from: `${y}-01-01T00:00:00Z`, to: `${Math.min(y + 3, year)}-01-01T00:00:00Z`, resolution: 'MONTH' });
      v.push(...monthly(j));
    }
    st.history = { year, v: v.filter((x) => x.kwh > 0) };
  });
  await step(!st.months || now - st.months.at >= TTL.months, async () => {
    const j = await call<Series>(st, '/energy', { from: `${year}-01-01T00:00:00Z`, to: new Date(now).toISOString(), resolution: 'MONTH' });
    st.months = { at: now, v: monthly(j) };
  });

  // het dagarchief aanvullen (eerste keer: de hele historie, daarna 1 verzoek per dag), op de achtergrond
  if (st.history && !error && now >= backoffUntil && !backfilling) void backfillDays(st).then(() => backfillQuarters(st));

  await writeJson(CACHE_FILE, st);
  // buiten de zonuren (of na middernacht, voor de eerste meting) staat er geen vermogen: dan is het 0
  const power = st.power && st.power.day === today ? st.power : undefined;
  const out: SolarData = { configured: true, nowW: sun && power && now - power.at < NOW_MAX_AGE ? power.nowW : 0, dayKwh: power?.dayKwh, lastUpdate: power?.lastUpdate, days: st.days?.v, months: [...new Map([...(st.history?.v ?? []), ...(st.months?.v ?? [])].map((x) => [x.m, x])).values()] };
  const at = Math.max(st.power?.at ?? 0, st.days?.at ?? 0, st.months?.at ?? 0);
  if (at) out.fetchedAt = new Date(at).toISOString();
  if (error) out.error = error;
  if (needsConnect) out.connectUrl = connectUrl();
  return out;
}

const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Haalt alle dagopbrengsten op tot en met gisteren. Hervat waar het gebleven was. SolarEdge geeft dagcijfers
 * hooguit een maand per verzoek en het gratis niveau 10 verzoeken per minuut, dus blokken van 30 dagen met 7 s ertussen.
 */
async function backfillDays(st: Stored): Promise<void> {
  backfilling = true;
  try {
    const file = (await readJson<DaysFile>(DAYS_FILE)) ?? { through: '', v: [] };
    const first = st.history?.v[0]?.m;
    const yesterday = addDays(dayStr(Date.now()), -1);
    if (!first) return;
    const have = new Map(file.v);
    let from = file.through ? addDays(file.through, 1) : `${first}-01`;
    let n = 0;
    while (from <= yesterday) {
      const to = addDays(from, 29) < yesterday ? addDays(from, 29) : yesterday;
      const j = await call<Series>(st, '/energy', { from: `${from}T00:00:00Z`, to: `${to}T22:00:00Z`, resolution: 'DAY' });
      for (const x of j.values ?? []) {
        const d = x.timestamp.slice(0, 10);
        if (d >= from && d <= to && x.value !== null) have.set(d, kwh(x.value));
      }
      const next: DaysFile = { through: to, v: [...have].sort(([a], [b]) => (a < b ? -1 : 1)) };
      await writeJson(DAYS_FILE, next);
      await writeJson(CACHE_FILE, st);
      from = addDays(to, 1);
      n++;
      if (from <= yesterday) await sleep(7000);
    }
    if (n) console.log(`SolarEdge: dagarchief bijgewerkt (${n} verzoeken, ${have.size} dagen tot ${yesterday})`);
  } catch (e) {
    backoffUntil = Date.now() + 15 * 60_000;
    console.warn(`SolarEdge: dagarchief gestopt, hervat later (${e instanceof Error ? e.message : 'fout'})`);
  } finally {
    backfilling = false;
  }
}

/** Opwek per kwartier: per dag (jjjj-mm-dd, lokale tijd) 96 waarden in W, het gemiddelde vermogen van het kwartier dat op dat moment begint. */
interface QuartersFile {
  /** laatste volledige dag in het archief */
  through: string;
  days: Record<string, number[]>;
}

/** Eerste dag van het kwartierarchief; zet SOLAREDGE_KWARTIEREN_VANAF=jjjj-mm-dd in .env voor een andere start. */
const QUARTERS_FROM = /^\d{4}-\d{2}-\d{2}$/.test(process.env.SOLAREDGE_KWARTIEREN_VANAF ?? '') ? (process.env.SOLAREDGE_KWARTIEREN_VANAF as string) : '2026-11-02';

/** Het tijdstip waarop een lokale dag (Europe/Amsterdam) begint. */
function localMidnight(day: string): string {
  const utc = Date.parse(`${day}T00:00:00Z`);
  for (const offsetH of [1, 2]) {
    const ms = utc - offsetH * 3_600_000;
    if (dayStr(ms) === day && hourNL(ms) === 0 && new Date(ms).getUTCMinutes() === 0) return new Date(ms).toISOString();
  }
  return new Date(utc - 3_600_000).toISOString();
}

/**
 * Vult het kwartierarchief aan tot en met gisteren, dag voor dag (2 credits per dag, 7 s tussen de verzoeken voor de
 * grens van 10 per minuut). Hervat waar het gebleven was. Tijdstempels zijn het begin van het kwartier in lokale tijd; bij de
 * zomertijdwissel worden dubbele uren gemiddeld.
 */
async function backfillQuarters(st: Stored): Promise<void> {
  if (backfillingQuarters) return;
  backfillingQuarters = true;
  try {
    const file = (await readJson<QuartersFile>(QUARTERS_FILE)) ?? { through: '', days: {} };
    const yesterday = addDays(dayStr(Date.now()), -1);
    let from = file.through && file.through >= QUARTERS_FROM ? addDays(file.through, 1) : QUARTERS_FROM;
    let n = 0;
    while (from <= yesterday) {
      const to = from;
      const values = await powerQuarters(st, Date.parse(localMidnight(from)), Date.parse(localMidnight(addDays(to, 1))), 7000);
      const sum: Record<string, number[]> = {};
      const cnt: Record<string, number[]> = {};
      for (const x of values) {
        const d = x.timestamp.slice(0, 10);
        if (d < from || d > to) continue;
        const q = Number(x.timestamp.slice(11, 13)) * 4 + Math.floor(Number(x.timestamp.slice(14, 16)) / 15);
        const s = (sum[d] ??= Array<number>(96).fill(0));
        const c = (cnt[d] ??= Array<number>(96).fill(0));
        if (x.value !== null) {
          s[q] += x.value;
          c[q]++;
        }
      }
      for (let d = from; d <= to; d = addDays(d, 1)) file.days[d] = (sum[d] ?? Array<number>(96).fill(0)).map((w, q) => Math.round(cnt[d]?.[q] ? w / cnt[d][q] : 0));
      file.through = to;
      await writeJson(QUARTERS_FILE, file);
      await writeJson(CACHE_FILE, st);
      from = addDays(to, 1);
      n++;
      if (from <= yesterday) await sleep(7000);
    }
    if (n) console.log(`SolarEdge: kwartierarchief bijgewerkt (${n} dagen, tot ${yesterday})`);
  } catch (e) {
    backoffUntil = Date.now() + 15 * 60_000;
    console.warn(`SolarEdge: kwartierarchief gestopt, hervat later (${e instanceof Error ? e.message : 'fout'})`);
  } finally {
    backfillingQuarters = false;
  }
}

/** Opwek per kwartier (W) per dag, voor het toetsen van het model op kwartierniveau. */
export async function getSolarQuarters(): Promise<QuartersFile> {
  return (await readJson<QuartersFile>(QUARTERS_FILE)) ?? { through: '', days: {} };
}

/** Alle dagopbrengsten (archief plus de recente reeks), voor vergelijkingen met eerdere jaren. */
export async function getSolarDays(): Promise<{ complete: boolean; through: string; days: Array<{ d: string; kwh: number }> }> {
  const file = (await readJson<DaysFile>(DAYS_FILE)) ?? { through: '', v: [] };
  const map = new Map(file.v);
  for (const x of mem?.days?.v ?? []) map.set(x.d, x.kwh);
  return { complete: file.through >= addDays(dayStr(Date.now()), -1), through: file.through, days: [...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([d, k]) => ({ d, kwh: k })) };
}

export async function getSolar(): Promise<SolarData> {
  if (!CLIENT_ID && !CLIENT_SECRET) return { configured: false };
  if (!CLIENT_ID || !CLIENT_SECRET) return { configured: true, error: 'SOLAREDGE_CLIENT_ID en SOLAREDGE_CLIENT_SECRET horen allebei in .env' };
  if (!(await readJson<Token>(TOKEN_FILE))?.refresh_token) return { configured: true, error: 'SolarEdge is nog niet gekoppeld: geef eenmalig toestemming', connectUrl: connectUrl() };
  busy ??= refresh().finally(() => {
    busy = null;
  });
  return busy;
}
