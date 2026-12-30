import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readJson } from './cache.ts';

/*
 * Tweede P1-meter: de Zonneplan Connect, als controle op de Sparky en om uren te vullen waarin wij niet maten.
 *
 * De Connect heeft geen (gedocumenteerde) lokale API: hij stuurt zijn metingen naar Zonneplan. We lezen ze terug via de API van
 * de Zonneplan-app. Die is onofficieel en kan veranderen; de vorm komt uit de open integratie fsaris/home-assistant-zonneplan-one:
 *   GET user-accounts/me                                            -> aansluitingen met hun contracten (type p1_installation)
 *   GET connections/<id>/electricity-delivered/charts/hours?date=   -> per uur d (afname) en p (teruglevering, negatief) in Wh
 * Deze koppeling leest alleen. Inloggen doe je zelf, eenmalig: npm run zonneplan:login.
 *
 * Bestanden in data/zonneplan/ (niet in git):
 *   koppeling.json  tokens en de id van de aansluiting (alleen jij kunt het lezen); naam en adres bewaren we niet
 *   uren.json       per dag de uurwaarden
 */

const BASE = (process.env.ZONNEPLAN_API_BASE ?? 'https://app-api.zonneplan.nl').replace(/\/$/, '');
const HEADERS = { 'content-type': 'application/json;charset=utf-8', accept: 'application/json', 'x-app-version': '5.10.1', 'x-app-environment': 'production' };
const DIR = join(DATA_DIR, 'zonneplan');
const LINK = join(DIR, 'koppeling.json');
const HOURS = join(DIR, 'uren.json');
const CLAIM_DIR = join(DIR, 'claim');
const MINUTES = join(DATA_DIR, 'p1', 'minuut');
const HOUR = 3_600_000;
const EVERY_MS = 10 * 60_000;
const BACKOFF_MS = 60 * 60_000;
/** zo ver terug halen we dagen op, en hoeveel oude dagen hooguit per ronde */
const DAYS_BACK = 30;
const PER_ROUND = 8;
/** Zonneplan kan uren later nog aanvullen: een dag is pas klaar als we hem ruim na afloop hebben opgehaald */
const SETTLE_MS = 36 * HOUR;
/** de Connect stuurt om de vijf minuten; een uur telt pas mee als het ruim voorbij was bij het ophalen */
const HOUR_READY_MS = 15 * 60_000;
/** liggen twee metingen van de Sparky verder uit elkaar, dan weten we de meterstand op het hele uur ertussen niet goed genoeg */
const MAX_BRACKET_S = 20 * 60;

interface Link {
  access: string;
  refresh: string;
  expiresAt: number;
  connection: string;
  /** eerste meting van de Connect (ms) */
  since: number | null;
  rejected?: boolean;
}

interface HoursFile {
  /** per dag: wanneer opgehaald, en de uren als [begin in ms, afname Wh, teruglevering Wh] */
  days: Record<string, { at: number; h: Array<[number, number, number]> }>;
  lastFetch?: number;
  error?: string | null;
}

export interface MeterCheckData {
  configured: boolean;
  error: string | null;
  lastFetch: number | null;
  since: number | null;
  /** per dag, over de uren die beide meters kennen (kWh) */
  days: Array<{ d: string; hours: number; sImp: number; sExp: number; zImp: number; zExp: number }>;
  /** per uur (kWh): Zonneplan, en de Sparky als we de meterstand rond beide uurgrenzen kennen */
  hours: Array<{ t: number; zImp: number; zExp: number; sImp: number | null; sExp: number | null }>;
}

const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (ms: number) => dayFmt.format(ms);
const r3 = (v: number) => Math.round(v * 1000) / 1000;

async function writeAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

class RateLimited extends Error {}

const request = (path: string, init: RequestInit = {}) =>
  fetch(`${BASE}/${path}`, { ...init, headers: { ...HEADERS, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) });
const post = (path: string, body: unknown) => request(path, { method: 'POST', body: JSON.stringify(body) });

// ---------- inloggen (alleen vanuit scripts/zonneplan-login.ts) ----------

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

const toTokens = (j: TokenReply, oldRefresh = '') => {
  if (!j.access_token) throw new Error('Zonneplan gaf geen toegangssleutel terug.');
  return { access: j.access_token, refresh: j.refresh_token ?? oldRefresh, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000 };
};

interface ErrorReply {
  error_description?: string;
}
/** De uitleg die Zonneplan zelf bij een fout geeft. */
const reason = (j: ErrorReply, status: number) => `${j.error_description ?? 'geen uitleg gegeven'} (HTTP ${status})`;

/** Stap 1: laat Zonneplan een code mailen. */
export async function requestCode(email: string): Promise<{ session: string; verifier: string }> {
  const verifier = randomBytes(72).toString('base64url');
  const res = await post('oauth/authorize-challenge', {
    response_type: 'code',
    email,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    source_name: 'Thuisdashboard',
  });
  // 403 met otp_required is hier het normale antwoord
  const j = (await res.json().catch(() => ({}))) as { otp_required?: boolean; auth_session?: string } & ErrorReply;
  if (!j.otp_required || !j.auth_session) throw new Error(`Zonneplan stuurde geen code: ${reason(j, res.status)}`);
  return { session: j.auth_session, verifier };
}

/** Stap 2: wissel de code om, zoek de aansluiting met de Connect en bewaar de koppeling. */
export async function submitCode(session: string, verifier: string, otp: string): Promise<{ since: number | null }> {
  const res = await post('oauth/authorize-challenge', { auth_session: session, otp });
  const j = (await res.json().catch(() => ({}))) as { authorization_code?: string } & ErrorReply;
  if (!res.ok || !j.authorization_code) throw new Error(`Zonneplan accepteert de code niet: ${reason(j, res.status)}`);
  const tok = await post('oauth/token', { grant_type: 'authorization_code', code: j.authorization_code, code_verifier: verifier });
  if (!tok.ok) throw new Error(`Inloggen mislukt (HTTP ${tok.status}).`);
  const tokens = toTokens((await tok.json()) as TokenReply);
  const me = await request('user-accounts/me', { headers: { Authorization: `Bearer ${tokens.access}` } });
  if (!me.ok) throw new Error(`Accountgegevens ophalen mislukt (HTTP ${me.status}).`);
  const data = ((await me.json()) as { data?: { address_groups?: Array<{ connections?: Array<{ uuid: string; contracts?: Array<{ type: string; end_date?: string | null; meta?: { electricity_first_measured_at?: string | null } }> }> }> } }).data;
  const found = (data?.address_groups ?? [])
    .flatMap((g) => g.connections ?? [])
    .flatMap((c) => (c.contracts ?? []).filter((k) => k.type === 'p1_installation' && !k.end_date).map((k) => ({ id: c.uuid, first: k.meta?.electricity_first_measured_at })));
  if (!found.length) throw new Error('Ingelogd, maar er staat nog geen Zonneplan Connect op dit account. Rond eerst de installatie in de Zonneplan-app af en probeer het dan opnieuw.');
  const since = found[0].first ? Date.parse(found[0].first) : null;
  await writeAtomic(LINK, { ...tokens, connection: found[0].id, since } satisfies Link);
  return { since };
}

// ---------- ophalen ----------

const linked = () => readJson<Link>(LINK);

/** Vernieuwt de sleutel en bewaart het nieuwe paar voordat het gebruikt wordt (een refresh-token werkt mogelijk maar één keer). */
async function refreshLink(l: Link): Promise<Link> {
  const res = await post('oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh });
  if (res.status === 429) throw new RateLimited();
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    await writeAtomic(LINK, { ...l, rejected: true });
    throw new Error('Zonneplan accepteert de koppeling niet meer. Log opnieuw in met npm run zonneplan:login.');
  }
  if (!res.ok) throw new Error(`Zonneplan gaf HTTP ${res.status} bij het vernieuwen van de sleutel.`);
  const next: Link = { ...l, ...toTokens((await res.json()) as TokenReply, l.refresh) };
  await writeAtomic(LINK, next);
  return next;
}

interface HoursReply {
  data?: { measurement_groups?: Array<{ type?: string; measurements?: Array<{ date: string; values?: { d?: number | null; p?: number | null } }> }> };
}

/** Uren van een dag; een uur zonder waarde laten we weg, zodat het geen nul lijkt. */
export function parseHours(j: HoursReply): Array<[number, number, number]> {
  const group = j.data?.measurement_groups?.find((g) => g.type === 'hours');
  return (group?.measurements ?? [])
    .filter((m) => typeof m.values?.d === 'number' && Number.isFinite(Date.parse(m.date)))
    .map((m): [number, number, number] => [Date.parse(m.date), Math.abs(m.values!.d!), Math.abs(m.values!.p ?? 0)])
    .sort((a, b) => a[0] - b[0]);
}

let busy = false;
let backoffUntil = 0;

async function sync(): Promise<void> {
  if (busy || Date.now() < backoffUntil) return;
  let link = await linked();
  if (!link || link.rejected) return;
  busy = true;
  const file = (await readJson<HoursFile>(HOURS)) ?? { days: {} };
  try {
    if (link.expiresAt - Date.now() < 5 * 60_000) link = await refreshLink(link);
    const load = async (d: string) => {
      const get = () => request(`connections/${encodeURIComponent(link!.connection)}/electricity-delivered/charts/hours?date=${d}`, { headers: { Authorization: `Bearer ${link!.access}` } });
      let res = await get();
      if (res.status === 401) {
        link = await refreshLink(link!);
        res = await get();
      }
      if (res.status === 429) throw new RateLimited();
      if (!res.ok) throw new Error(`Zonneplan gaf HTTP ${res.status}.`);
      file.days[d] = { at: Date.now(), h: parseHours((await res.json()) as HoursReply) };
    };
    const now = Date.now();
    const today = dayKey(now);
    await load(today);
    const noon = Date.parse(`${today}T12:00:00Z`);
    const from = Math.max(noon - DAYS_BACK * 24 * HOUR, link.since ?? 0);
    let left = PER_ROUND;
    for (let t = noon - 24 * HOUR; t >= from - 24 * HOUR && left > 0; t -= 24 * HOUR) {
      const d = dayKey(t);
      if (link.since && d < dayKey(link.since)) break;
      const have = file.days[d];
      // eens per ronde de dagen die we nog niet hebben, en die nog kunnen veranderen hooguit om de zes uur
      if (have && (have.at - (t + 12 * HOUR) > SETTLE_MS || now - have.at < 6 * HOUR)) continue;
      await load(d);
      left--;
    }
    file.error = null;
    file.lastFetch = Date.now();
  } catch (e) {
    if (e instanceof RateLimited) {
      backoffUntil = Date.now() + BACKOFF_MS;
      file.error = 'Te veel aanroepen bij Zonneplan (429); over een uur weer.';
    } else file.error = `Ophalen mislukt: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    await writeAtomic(HOURS, file).catch(() => undefined);
    busy = false;
  }
}

/** Eén proces per ronde: het eerste dat het claimbestand aanmaakt (dashboard en collector draaien vaak tegelijk). */
async function claimSlot(slot: number): Promise<boolean> {
  try {
    await mkdir(CLAIM_DIR, { recursive: true });
    await writeFile(join(CLAIM_DIR, String(slot)), String(process.pid), { flag: 'wx' });
  } catch {
    return false;
  }
  for (const f of await readdir(CLAIM_DIR).catch(() => [])) if (Number(f) < slot - 3) await unlink(join(CLAIM_DIR, f)).catch(() => undefined);
  return true;
}

async function tick(): Promise<void> {
  if (!(await linked())) return;
  if (await claimSlot(Math.floor(Date.now() / EVERY_MS))) await sync();
}

// ---------- vergelijken met de Sparky ----------

/** Meterstand van de Sparky op een moment: [seconden, afname kWh, teruglevering kWh] */
export type Point = [number, number, number];

const minuteCache = new Map<string, { mtime: number; points: Point[] }>();
async function sparkyPoints(day: string): Promise<Point[]> {
  const path = join(MINUTES, `${day}.jsonl`);
  const st = await stat(path).catch(() => null);
  if (!st) return [];
  const hit = minuteCache.get(day);
  if (hit && hit.mtime === st.mtimeMs) return hit.points;
  const points: Point[] = [];
  for (const line of (await readFile(path, 'utf8')).split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as number[];
      // de laatste vier velden zijn de meterstanden aan het eind van die minuut
      if (r.length >= 17) points.push([r[0] + 60, r[13] + r[14], r[15] + r[16]]);
    } catch {
      /* half geschreven regel overslaan */
    }
  }
  minuteCache.set(day, { mtime: st.mtimeMs, points });
  return points;
}

/** Meterstand op een heel uur, geschat tussen de meting ervoor en erna; null als die te ver uit elkaar liggen. */
export function meterAt(points: Point[], s: number): [number, number] | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < s) lo = mid + 1;
    else hi = mid;
  }
  const b = points[lo];
  if (!b) return null;
  if (b[0] === s) return [b[1], b[2]];
  const a = points[lo - 1];
  if (!a || b[0] - a[0] > MAX_BRACKET_S) return null;
  const f = (s - a[0]) / (b[0] - a[0]);
  return [a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])];
}

/**
 * Legt de uren van Zonneplan naast de meterstanden van de Sparky. De meterstand loopt door als wij niet meten, dus tussen twee
 * bekende uurgrenzen klopt het totaal ook als er uren tussen zitten die we niet per uur kennen.
 */
export function compare(z: Array<[number, number, number]>, points: Point[]): Pick<MeterCheckData, 'days' | 'hours'> {
  const zh = new Map(z.map(([t, d, p]) => [t, [d / 1000, p / 1000] as const]));
  const hours: MeterCheckData['hours'] = z.map(([t, d, p]) => {
    const a = meterAt(points, t / 1000);
    const b = meterAt(points, (t + HOUR) / 1000);
    return { t, zImp: d / 1000, zExp: p / 1000, sImp: a && b ? r3(b[0] - a[0]) : null, sExp: a && b ? r3(b[1] - a[1]) : null };
  });
  const byDay = new Map<string, number[]>();
  for (const [t] of z) byDay.set(dayKey(t), [...(byDay.get(dayKey(t)) ?? []), t]);
  const days: MeterCheckData['days'] = [];
  for (const [d, ts] of byDay) {
    const sum = { d, hours: 0, sImp: 0, sExp: 0, zImp: 0, zExp: 0 };
    let from: { t: number; m: [number, number] } | null = null;
    for (let t = ts[0]; t <= ts[ts.length - 1] + HOUR; t += HOUR) {
      const m = meterAt(points, t / 1000);
      if (!m) continue;
      if (from) {
        const part: Array<readonly [number, number] | undefined> = [];
        for (let h = from.t; h < t; h += HOUR) part.push(zh.get(h));
        if (part.every((x) => x !== undefined)) {
          sum.hours += part.length;
          sum.sImp += m[0] - from.m[0];
          sum.sExp += m[1] - from.m[1];
          for (const x of part) {
            sum.zImp += x![0];
            sum.zExp += x![1];
          }
        }
      }
      from = { t, m };
    }
    days.push({ d, hours: sum.hours, sImp: r3(sum.sImp), sExp: r3(sum.sExp), zImp: r3(sum.zImp), zExp: r3(sum.zExp) });
  }
  return { days, hours };
}

/** Het uur waarin de Connect begon is niet compleet, en het lopende uur ook niet. */
function completeHours(file: HoursFile, link: Link, keys: string[]): Array<[number, number, number]> {
  const start = link.since ? Math.ceil(link.since / HOUR) * HOUR : 0;
  return keys.flatMap((k) => file.days[k].h.filter(([t]) => t >= start && t + HOUR + HOUR_READY_MS <= file.days[k].at));
}

export const zonneplan = {
  configured: async () => (await linked()) !== null,
  start() {
    void tick();
    setInterval(() => void tick(), 60_000);
  },
  /** Alle complete uren die we van de tweede meter hebben: begin (ms) -> [afname, teruglevering] in kWh. */
  async hours(): Promise<Map<number, [number, number]>> {
    const link = await linked();
    const file = link && (await readJson<HoursFile>(HOURS));
    return new Map(file ? completeHours(file, link, Object.keys(file.days)).map(([t, d, p]) => [t, [d / 1000, p / 1000]]) : []);
  },
  /** Meteen na het inloggen één keer ophalen. */
  syncNow: sync,
  async read(): Promise<MeterCheckData> {
    const link = await linked();
    if (!link) return { configured: false, error: null, lastFetch: null, since: null, days: [], hours: [] };
    const file = (await readJson<HoursFile>(HOURS)) ?? { days: {} };
    const keys = Object.keys(file.days).sort().slice(-DAYS_BACK - 1);
    const z = completeHours(file, link, keys);
    const points = z.length ? (await Promise.all([...keys, dayKey(Date.parse(`${keys[keys.length - 1]}T12:00:00Z`) + 24 * HOUR)].map(sparkyPoints))).flat().sort((a, b) => a[0] - b[0]) : [];
    const error = link.rejected ? 'Zonneplan accepteert de koppeling niet meer. Log opnieuw in met npm run zonneplan:login.' : (file.error ?? null);
    return { configured: true, error, lastFetch: file.lastFetch ?? null, since: link.since, ...compare(z, points) };
  },
};
