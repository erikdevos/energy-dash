import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readJson } from './cache.ts';
import { vatSamen, verwerk, type MeetDag, type MeetStand, type Meting } from './batterijmeting.ts';
import { chargee } from './chargee.ts';
import { getPricesToday } from './prices.ts';

/*
 * Indevolt-thuisbatterij via de lokale HTTP-API ("Open Data", poort 8080, aan te zetten in de Indevolt-app):
 *   POST http://<host>:8080/rpc/Indevolt.GetData?config={"t":[6002,...]}  ->  {"6002": 92, ...}
 * Deze koppeling leest alleen: er staat bewust geen SetData in, dus het dashboard kan de batterij niet aansturen.
 *
 * De datapunten komen uit de open Python-client indevolt-api en de Home Assistant-integratie (SolidFlex 2000/3000). Voor de
 * SolidFlex 3600 AC zijn ze nog niet op een echt apparaat gecontroleerd; wat het apparaat niet kent, blijft null.
 *
 * Alleen het proces dat ook de P1-meter verzamelt, leest de batterij uit (één vraag tegelijk, meer kan het apparaat slecht
 * aan). Andere processen lezen de bestanden in data/indevolt/:
 *   state.json          laatste meting, het lopende kwartier en vandaag
 *   dagen.json          geladen en geleverd per afgesloten dag (kWh, aan de kant van het stopcontact)
 *   kwartier/jjjj-mm.jsonl   per kwartier: lading en gemiddeld vermogen
 *   meting.json         rendement per vermogen en stand-by, per afgesloten dag (zie batterijmeting.ts)
 */

const HOST = process.env.INDEVOLT_HOST?.trim() ?? '';
const HOST_OK = /^[\w.-]+(:\d+)?$/.test(HOST);
const POLL_MS = Math.max(5, Number(process.env.INDEVOLT_POLL_SECONDS) || 10) * 1000;
const STALE_MS = 3 * 60_000;
const QUARTER = 900_000;
const DIR = join(DATA_DIR, 'indevolt');
const STATE = join(DIR, 'state.json');
const DAYS = join(DIR, 'dagen.json');
const METING = join(DIR, 'meting.json');
/** zoveel dagen tellen mee in het rendement per vermogen en de stand-by */
const METING_DAGEN = 30;

const P = {
  mode: 7101,
  capacity: 142,
  acIn: 2101,
  acOut: 2108,
  acInKwh: 2107,
  acOutKwh: 2104,
  dcW: 6000,
  state: 6001,
  soc: 6002,
  minSoc: 6105,
  meter: 7120,
  soh: 9002,
  temp: 9012,
  cycles: 8646,
} as const;

const MODES: Record<number, string> = { 0: 'Buitenshuis', 1: 'Zelfverbruik', 4: 'Directe aansturing', 5: 'Laadschema' };

export interface BatteryNow {
  t: number;
  /** lading in % */
  soc: number | null;
  /** vermogen aan het stopcontact (W): plus = laden, min = leveren aan het huis */
  w: number | null;
  mode: string | null;
  capKwh: number | null;
  /** ondergrens van de lading in % */
  minSoc: number | null;
  tempC: number | null;
  soh: number | null;
  cycles: number | null;
  /** ziet de batterij zijn eigen P1- of CT-meter? */
  meterOk: boolean | null;
}

interface Sample extends BatteryNow {
  /** tellerstanden (kWh) */
  inKwh: number | null;
  outKwh: number | null;
  /** accuvermogen (W) en status, voor rendement en stand-by; ontbreekt in oudere bestanden */
  dcW?: number | null;
  state?: number | null;
}

interface StateFile {
  last?: Sample;
  error?: string | null;
  since?: number;
  /** het lopende kwartier: som van de metingen */
  open?: { t: number; n: number; w: number; soc: number | null };
  /** vandaag: tellerstanden aan het begin */
  today?: { d: string; in0: number; out0: number };
  /** rendement en stand-by van vandaag */
  meting?: MeetStand;
}

export interface BatteryData {
  configured: boolean;
  error: string | null;
  /** eerste meting (ms) */
  since: number | null;
  now: (BatteryNow & { stale: boolean }) | null;
  /** per kwartier vanaf gisteren 00:00; w = gemiddeld vermogen (W, plus = laden), price = beursprijs excl. BTW (€/kWh), tot het eind van vandaag */
  quarters: { from: number; soc: Array<number | null>; w: Array<number | null>; price: Array<number | null> };
  /** geladen en geleverd per dag (kWh), oud naar nieuw; de laatste is vandaag */
  days: Array<{ d: string; inKwh: number; outKwh: number }>;
  /** rendement per vermogen en stand-by over de laatste 30 dagen; null = nog niets gemeten */
  meting: Meting | null;
}

const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (ms: number) => dayFmt.format(ms);
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const configured = () => HOST !== '';

/** Schrijven via een tijdelijk bestand, zodat een lezend proces nooit een half bestand ziet. */
async function writeAtomic(path: string, value: unknown) {
  await mkdir(DIR, { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(value));
  await rename(`${path}.tmp`, path);
}

/** Vertaalt het antwoord van de batterij; wat ontbreekt of geen getal is, wordt null. */
export function parseSample(raw: Record<string, unknown>, t: number): Sample {
  const num = (id: number): number | null => {
    const v = raw[String(id)];
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const acIn = num(P.acIn);
  const acOut = num(P.acOut);
  const state = num(P.state);
  const dc = num(P.dcW);
  let w: number | null = null;
  if (acIn !== null || acOut !== null) w = (acIn ?? 0) - (acOut ?? 0);
  // zonder wisselstroomwaarden: het accuvermogen, met de richting uit de status (het teken verschilt per bron)
  else if (dc !== null && state !== null) w = state === 1001 ? Math.abs(dc) : state === 1002 ? -Math.abs(dc) : 0;
  const mode = num(P.mode);
  const meter = num(P.meter);
  return {
    t,
    soc: num(P.soc),
    w: w === null ? null : Math.round(w),
    mode: mode === null ? null : (MODES[mode] ?? `Stand ${mode}`),
    capKwh: num(P.capacity),
    minSoc: num(P.minSoc),
    tempC: num(P.temp),
    soh: num(P.soh),
    cycles: num(P.cycles),
    meterOk: meter === null ? null : meter === 1001,
    inKwh: num(P.acInKwh),
    outKwh: num(P.acOutKwh),
    dcW: dc,
    state,
  };
}

async function fetchSample(): Promise<Sample> {
  if (!HOST_OK) throw new Error('INDEVOLT_HOST is geen geldig adres: vul alleen het IP-adres of de hostnaam in');
  const base = HOST.includes(':') ? HOST : `${HOST}:8080`;
  const config = encodeURIComponent(JSON.stringify({ t: Object.values(P) }));
  let res: Response;
  try {
    // geen keep-alive: het apparaat kan slecht tegen open verbindingen
    res = await fetch(`http://${base}/rpc/Indevolt.GetData?config=${config}`, { method: 'POST', headers: { connection: 'close' }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error('De batterij is niet bereikbaar. Klopt het IP-adres, en staat de lokale API aan in de Indevolt-app?');
  }
  if (res.status === 401) throw new Error('De batterij vraagt om een wachtwoord; dat ondersteunt deze koppeling nog niet.');
  if (!res.ok) throw new Error(`De batterij antwoordt met foutcode ${res.status}.`);
  const s = parseSample((await res.json()) as Record<string, unknown>, Date.now());
  if (s.soc === null && s.w === null) throw new Error('De batterij antwoordt, maar zonder lading of vermogen. Waarschijnlijk gebruikt dit model andere datapunten.');
  return s;
}

async function readDays(): Promise<BatteryData['days']> {
  return (await readJson<BatteryData['days']>(DAYS)) ?? [];
}

/** Verwerkt één meting in de bestanden. */
async function store(s: Sample): Promise<void> {
  const st = (await readJson<StateFile>(STATE)) ?? {};
  const q = Math.floor(s.t / QUARTER) * QUARTER;
  if (st.open && st.open.t !== q) {
    const o = st.open;
    await mkdir(join(DIR, 'kwartier'), { recursive: true });
    await appendFile(join(DIR, 'kwartier', `${dayKey(o.t).slice(0, 7)}.jsonl`), `${JSON.stringify({ t: o.t, soc: o.soc, w: Math.round(o.w / o.n), n: o.n })}\n`);
    st.open = undefined;
  }
  if (s.w !== null) {
    const o = st.open ?? { t: q, n: 0, w: 0, soc: null };
    st.open = { t: q, n: o.n + 1, w: o.w + s.w, soc: s.soc ?? o.soc };
  }

  const inKwh = s.inKwh ?? st.last?.inKwh ?? null;
  const outKwh = s.outKwh ?? st.last?.outKwh ?? null;
  if (inKwh !== null && outKwh !== null) {
    const d = dayKey(s.t);
    const prevIn = st.last?.inKwh ?? inKwh;
    const prevOut = st.last?.outKwh ?? outKwh;
    if (st.today && st.today.d !== d) {
      const days = (await readDays()).filter((x) => x.d !== st.today!.d);
      days.push({ d: st.today.d, inKwh: r3(Math.max(0, prevIn - st.today.in0)), outKwh: r3(Math.max(0, prevOut - st.today.out0)) });
      await writeAtomic(DAYS, days);
      // wat er tijdens een gat in de meting bijkwam, telt bij de nieuwe dag
      st.today = { d, in0: prevIn, out0: prevOut };
    }
    if (!st.today) st.today = { d, in0: inKwh, out0: outKwh };
    // een teller die terugspringt (vervangen of gereset apparaat): opnieuw beginnen
    if (inKwh < st.today.in0) st.today.in0 = inKwh;
    if (outKwh < st.today.out0) st.today.out0 = outKwh;
  }
  const punt = (x: Sample) => ({ t: x.t, w: x.w, dcW: x.dcW ?? null, state: x.state ?? null, soc: x.soc, capKwh: x.capKwh });
  const m = verwerk(st.meting, st.last && punt(st.last), punt(s), dayKey(s.t));
  if (m.klaar) await writeAtomic(METING, [...((await readJson<MeetDag[]>(METING)) ?? []).filter((x) => x.d !== m.klaar!.d), m.klaar]);
  st.meting = m.stand;

  await writeAtomic(STATE, { ...st, last: { ...s, inKwh, outKwh }, since: st.since ?? s.t, error: null } satisfies StateFile);
}

let busy = false;
async function tick() {
  if (busy || !chargee.collecting) return;
  busy = true;
  try {
    await store(await fetchSample());
  } catch (e) {
    const st = (await readJson<StateFile>(STATE)) ?? {};
    await writeAtomic(STATE, { ...st, error: e instanceof Error ? e.message : String(e) }).catch(() => undefined);
  } finally {
    busy = false;
  }
}

async function readQuarters(from: number, now: number, open: StateFile['open']): Promise<BatteryData['quarters']> {
  const n = Math.floor((now - from) / QUARTER) + 1;
  const soc = new Array<number | null>(n).fill(null);
  const w = new Array<number | null>(n).fill(null);
  // de prijzen van vandaag zijn al bekend, dus die lopen door tot middernacht
  const eod = new Date(now);
  const nPrice = Math.round((new Date(eod.getFullYear(), eod.getMonth(), eod.getDate() + 1).getTime() - from) / QUARTER);
  const price = new Array<number | null>(nPrice).fill(null);
  const put = (t: number, s: number | null, p: number) => {
    const i = (t - from) / QUARTER;
    if (i >= 0 && i < n) {
      soc[i] = s;
      w[i] = Math.round(p);
    }
  };
  for (const m of new Set([dayKey(from).slice(0, 7), dayKey(now).slice(0, 7)])) {
    const text = await readFile(join(DIR, 'kwartier', `${m}.jsonl`), 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const x = JSON.parse(line) as { t: number; soc: number | null; w: number };
        put(x.t, x.soc, x.w);
      } catch {
        /* afgebroken regel overslaan */
      }
    }
  }
  if (open) put(open.t, open.soc, open.w / open.n);
  for (const p of await getPricesToday().catch(() => [])) {
    const i = (Date.parse(p.t) - from) / QUARTER;
    for (let k = Math.max(0, i); k < Math.min(nPrice, i + 4); k++) price[k] = p.price;
  }
  return { from, soc, w, price };
}

async function read(): Promise<BatteryData> {
  const empty: BatteryData = { configured: configured(), error: null, since: null, now: null, quarters: { from: 0, soc: [], w: [], price: [] }, days: [], meting: null };
  if (!configured()) return empty;
  const st = (await readJson<StateFile>(STATE)) ?? {};
  const now = Date.now();
  const midnight = new Date();
  const from = new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() - 1).getTime();
  const days = await readDays();
  const last = st.last;
  if (st.today && last && last.inKwh !== null && last.outKwh !== null) {
    days.push({ d: st.today.d, inKwh: r3(Math.max(0, last.inKwh - st.today.in0)), outKwh: r3(Math.max(0, last.outKwh - st.today.out0)) });
  }
  return {
    ...empty,
    error: st.error ?? null,
    since: st.since ?? null,
    now: last
      ? {
          t: last.t,
          stale: now - last.t > STALE_MS,
          soc: last.soc,
          w: last.w,
          mode: last.mode,
          capKwh: last.capKwh,
          minSoc: last.minSoc,
          tempC: last.tempC,
          soh: last.soh,
          cycles: last.cycles,
          meterOk: last.meterOk,
        }
      : null,
    quarters: await readQuarters(from, now, st.open),
    days,
    meting: vatSamen([...((await readJson<MeetDag[]>(METING)) ?? []), ...(st.meting ? [st.meting.dag] : [])].slice(-METING_DAGEN)),
  };
}

export const battery = {
  configured,
  start() {
    if (!configured()) return;
    setInterval(() => void tick(), POLL_MS);
  },
  read,
};
