import { createHash } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readJson } from './cache.ts';
import { estimateCycle, liveWatts, loadP1Range, type Estimate } from './dryerenergy.ts';

/*
 * AEG-wasdroger via de Electrolux Group API (developer.electrolux.one, gratis tot 5.000 aanroepen per dag).
 * De API geeft status, fase, programma en een beurtenteller, maar geen energie of vermogen. We meten daarom elke minuut de
 * status, leiden de droogbeurten daaruit af en schatten het verbruik per beurt uit de P1-meter (server/dryerenergy.ts).
 *
 * Eén proces per minuut meet (claimbestand, zoals bij Adax), zodat dashboard en collector elkaar niet in de weg zitten.
 * De tokens staan in data/electrolux/tokens.json (alleen jij kunt het lezen): een refresh-token werkt maar één keer, dus het
 * nieuwe paar wordt bewaard voordat we het gebruiken. Zonder AEG_REFRESH_TOKEN werkt de koppeling tot het access token verloopt.
 */

const BASE = 'https://api.developer.electrolux.one';
const DIR = join(DATA_DIR, 'electrolux');
const TOKENS = join(DIR, 'tokens.json');
const STATE = join(DIR, 'state.json');
const EVENTS = join(DIR, 'events.jsonl');
const CLAIM_DIR = join(DIR, 'claim');
const EVERY_MS = 60_000;
const LEAD_MS = 8_000;
const TIMEOUT_MS = 15_000;
/** Vernieuw het access token als het binnen vijf minuten verloopt. */
const REFRESH_MARGIN_MS = 5 * 60_000;
const RATE_LIMIT_WAIT_MS = 5 * 60_000;
/** Toestanden waarin de droger een beurt draait. Staat bewust op één plek: aan te passen zodra we de echte waarden gezien hebben. */
const ACTIVE = new Set(['RUNNING', 'PAUSED']);
/** Een gemeten tijdstip is oud als de laatste meting langer dan dit geleden is (laptop in slaap, collector gestopt). */
const STALE_MS = 5 * 60_000;
/** Een tellerstand telt bij een beurt die binnen dit venster rond start en eind valt. */
const TICK_BEFORE_MS = 5 * 60_000;
const TICK_AFTER_MS = 30 * 60_000;
const MAX_CYCLES = 600;
/** Zo lang na het einde van een beurt wachten we met het vastzetten van de schatting: de rustige minuten erna horen bij de ondergrens. */
const SETTLE_MS = 40 * 60_000;

interface Tokens {
  seed: string;
  access: string | null;
  refresh: string | null;
  expiresAt: number | null;
  /** de API wees het token af en er is geen werkend refresh-token meer: pas weer proberen met nieuwe tokens in .env */
  rejected?: boolean;
}

interface Snapshot {
  t: number;
  conn: string | null;
  status: string | null;
  state: string | null;
  phase: string | null;
  door: string | null;
  program: string | null;
  /** resterende tijd en starttijd zoals de API ze meldt, -1 = niet van toepassing; eenheid (vermoedelijk seconden) nog niet bevestigd */
  timeToEnd: number | null;
  counter: number | null;
  load: number | null;
  eco: number | null;
}

interface StateFile {
  applianceId?: string;
  model?: string;
  pnc?: string;
  last?: Snapshot;
  /** eerste meting ooit (ms) */
  since?: number;
  error?: string | null;
  errorAt?: number;
}

type Event = { t: number; k: 'state'; s: string | null; p: string | null; prog: string | null } | { t: number; k: 'count'; n: number; d: number };

const env = () => ({
  key: process.env.AEG_API_KEY?.trim() || null,
  access: (process.env.AEG_ACCESS_TOKEN ?? process.env.ELECTROLUX_ACCESS_TOKEN ?? process.env.AEG_TOKEN)?.trim() || null,
  refresh: process.env.AEG_REFRESH_TOKEN?.trim() || null,
});
const configured = () => {
  const e = env();
  return !!e.key && !!(e.access || e.refresh);
};
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

function jwtExpiry(token: string | null): number | null {
  if (!token) return null;
  try {
    const exp = (JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { exp?: number }).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Schrijft in één keer, zodat een lezer nooit een half bestand ziet. */
async function writeAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(DIR, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, path);
}

async function saveTokens(t: Tokens): Promise<void> {
  await mkdir(DIR, { recursive: true });
  const tmp = `${TOKENS}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(t), { mode: 0o600 });
  await rename(tmp, TOKENS);
}

/** De bewaarde tokens, of een nieuw begin uit .env als je daar andere tokens hebt neergezet. */
async function loadTokens(): Promise<Tokens> {
  const e = env();
  const seed = hash(`${e.access ?? ''}|${e.refresh ?? ''}`);
  const stored = await readJson<Tokens>(TOKENS);
  if (stored && stored.seed === seed) return stored;
  const fresh: Tokens = { seed, access: e.access, refresh: e.refresh, expiresAt: jwtExpiry(e.access) };
  await saveTokens(fresh);
  return fresh;
}

class RateLimited extends Error {}

async function request(path: string, init: RequestInit & { headers?: Record<string, string> }): Promise<Response> {
  return fetch(`${BASE}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** Vernieuwt het token paar. Het nieuwe paar wordt bewaard voordat het gebruikt wordt; null als dat niet lukt. */
async function refreshTokens(t: Tokens): Promise<Tokens | null> {
  const key = env().key;
  if (!key || !t.refresh) return null;
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': key, Accept: 'application/json' };
  let res = await request('/api/v1/token/refresh', { method: 'POST', headers, body: JSON.stringify({ refreshToken: t.refresh }) });
  if ((res.status === 401 || res.status === 403) && t.access) {
    // sommige omgevingen willen ook het (verlopen) access token zien; een mislukte poging verbruikt het refresh-token niet
    res = await request('/api/v1/token/refresh', { method: 'POST', headers: { ...headers, Authorization: `Bearer ${t.access}` }, body: JSON.stringify({ refreshToken: t.refresh }) });
  }
  if (!res.ok) return null;
  const j = (await res.json()) as { accessToken?: string; refreshToken?: string; expiresIn?: number };
  if (!j.accessToken || !j.refreshToken) return null;
  const next: Tokens = { seed: t.seed, access: j.accessToken, refresh: j.refreshToken, expiresAt: j.expiresIn ? Date.now() + j.expiresIn * 1000 : jwtExpiry(j.accessToken) };
  await saveTokens(next);
  return next;
}

async function authed<T>(path: string, t: Tokens, key: string): Promise<{ status: number; json: T | null }> {
  const res = await request(path, { headers: { Authorization: `Bearer ${t.access}`, 'x-api-key': key, Accept: 'application/json' } });
  if (res.status === 429) throw new RateLimited();
  return { status: res.status, json: res.ok ? ((await res.json()) as T) : null };
}

interface ApplianceRow {
  applianceId: string;
  applianceType?: string;
}
interface Reported {
  applianceState?: string;
  cyclePhase?: string;
  doorState?: string;
  timeToEnd?: number;
  totalCycleCounter?: number;
  measuredLoadWeight?: number;
  userSelections?: { programUID?: string };
  fCMiscellaneousState?: { ecoLevel?: number };
}
interface RawState {
  connectionState?: string;
  status?: string;
  properties?: { reported?: Reported };
}

let busy = false;
let backoffUntil = 0;

async function sample(): Promise<void> {
  if (busy || Date.now() < backoffUntil) return;
  busy = true;
  const file = (await readJson<StateFile>(STATE)) ?? {};
  const fail = async (error: string | null) => {
    file.error = error;
    file.errorAt = Date.now();
    await writeAtomic(STATE, file);
  };
  try {
    const key = env().key;
    if (!key) return;
    let t = await loadTokens();
    if (t.rejected) return;
    const expiring = !t.access || (t.expiresAt !== null && t.expiresAt - Date.now() < REFRESH_MARGIN_MS);
    if (expiring) {
      const next = await refreshTokens(t);
      if (next) t = next;
      else if (!t.access || (t.expiresAt !== null && t.expiresAt < Date.now())) {
        await saveTokens({ ...t, rejected: true });
        return void (await fail('Het access token is verlopen en er is geen werkend refresh-token. Haal nieuwe tokens op in het dashboard van developer.electrolux.one.'));
      }
    }
    const call = async <T>(path: string) => {
      let r = await authed<T>(path, t, key);
      if (r.status === 401) {
        const next = await refreshTokens(t);
        if (!next) {
          await saveTokens({ ...t, rejected: true });
          return r;
        }
        t = next;
        r = await authed<T>(path, t, key);
      }
      return r;
    };
    if (!file.applianceId) {
      const list = await call<ApplianceRow[]>('/api/v1/appliances');
      const dryer = list.json?.find((a) => a.applianceType === 'TD');
      if (!dryer) return void (await fail(list.status === 401 ? 'De API wijst het token af (401).' : 'Geen wasdroger gevonden bij deze sleutel.'));
      file.applianceId = dryer.applianceId;
      const info = await call<{ applianceInfo?: { model?: string; pnc?: string } }>(`/api/v1/appliances/${encodeURIComponent(dryer.applianceId)}/info`);
      file.model = info.json?.applianceInfo?.model;
      file.pnc = info.json?.applianceInfo?.pnc;
    }
    const res = await call<RawState>(`/api/v1/appliances/${encodeURIComponent(file.applianceId)}/state`);
    if (!res.json) {
      if (res.status === 404) delete file.applianceId;
      return void (await fail(res.status === 401 ? 'De API wijst het token af (401): haal nieuwe tokens op in het dashboard.' : `Electrolux gaf HTTP ${res.status}.`));
    }
    const r = res.json.properties?.reported ?? {};
    const now = Date.now();
    const snap: Snapshot = {
      t: now,
      conn: res.json.connectionState ?? null,
      status: res.json.status ?? null,
      state: r.applianceState ?? null,
      phase: r.cyclePhase ?? null,
      door: r.doorState ?? null,
      program: r.userSelections?.programUID ?? null,
      timeToEnd: typeof r.timeToEnd === 'number' ? r.timeToEnd : null,
      counter: typeof r.totalCycleCounter === 'number' ? r.totalCycleCounter : null,
      load: typeof r.measuredLoadWeight === 'number' ? r.measuredLoadWeight : null,
      eco: typeof r.fCMiscellaneousState?.ecoLevel === 'number' ? r.fCMiscellaneousState.ecoLevel : null,
    };
    const prev = file.last;
    const events: Event[] = [];
    if (!prev || prev.state !== snap.state || prev.phase !== snap.phase) events.push({ t: now, k: 'state', s: snap.state, p: snap.phase, prog: snap.program });
    if (prev && prev.counter !== null && snap.counter !== null && snap.counter > prev.counter) events.push({ t: now, k: 'count', n: snap.counter, d: snap.counter - prev.counter });
    if (events.length) {
      await mkdir(DIR, { recursive: true });
      await appendFile(EVENTS, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    }
    file.last = snap;
    file.since ??= now;
    file.error = null;
    await writeAtomic(STATE, file);
  } catch (e) {
    if (e instanceof RateLimited) {
      backoffUntil = Date.now() + RATE_LIMIT_WAIT_MS;
      await fail('Te veel aanroepen bij Electrolux (429); er is 5 minuten gewacht.');
    } else await fail(`Meting mislukt: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy = false;
  }
}

/** Mag dit proces deze minuut meten? Eén proces per minuut: het eerste dat het claimbestand aanmaakt. */
async function claimSlot(slot: number): Promise<boolean> {
  try {
    await mkdir(CLAIM_DIR, { recursive: true });
    await writeFile(join(CLAIM_DIR, String(slot)), String(process.pid), { flag: 'wx' });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'EEXIST';
  }
  void readdir(CLAIM_DIR)
    .then((files) => Promise.all(files.filter((f) => Number(f) < slot - 30).map((f) => unlink(join(CLAIM_DIR, f)).catch(() => undefined))))
    .catch(() => undefined);
  return true;
}

function schedule(): void {
  const now = Date.now();
  const next = Math.ceil((now + LEAD_MS + 2000) / EVERY_MS) * EVERY_MS - LEAD_MS;
  setTimeout(() => {
    schedule();
    void claimSlot(Math.round((Date.now() + LEAD_MS) / EVERY_MS)).then((mine) => {
      if (mine) void sample();
    });
  }, next - now).unref();
}

export interface DryerCycle {
  start: number;
  /** null = draait nog */
  end: number | null;
  program: string | null;
  /** geschat verbruik uit P1; null = geen schatting mogelijk (te weinig P1-minuten of geen duidelijk verschil) */
  fase: number | null;
  avgW: number | null;
  kwh: number | null;
  q: 'goed' | 'ruw' | null;
}

export interface DryerData {
  configured: boolean;
  /** pas als de laatste meting recent is, weten we de actuele status */
  now: {
    t: number;
    stale: boolean;
    connected: boolean;
    state: string | null;
    phase: string | null;
    door: string | null;
    program: string | null;
    running: boolean;
    /** resterende tijd in minuten volgens de droger, null als er niets draait of de droger niets meldt */
    remainingMin: number | null;
    /** start van de lopende beurt (ms) */
    since: number | null;
  } | null;
  /** schatting van het vermogen van de droger nu (W), uit P1; null als er niets draait of er nog geen betrouwbare schatting is */
  live: { w: number; fase: number } | null;
  model: string | null;
  pnc: string | null;
  /** stand van de beurtenteller in de droger (alle beurten ooit) */
  lifetime: number | null;
  /** eerste meting van ons (ms); alles hieronder telt vanaf dat moment */
  since: number | null;
  error: string | null;
  /** oud naar nieuw */
  cycles: DryerCycle[];
  /** beurten die de teller telde maar die we niet zagen draaien (laptop in slaap, collector uit): tijdstip waarop we het merkten en aantal */
  unseen: Array<{ t: number; n: number }>;
}

async function readEvents(): Promise<Event[]> {
  try {
    return (await readFile(EVENTS, 'utf8'))
      .split('\n')
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as Event];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

const estimates = new Map<string, Estimate | null>();

async function read(): Promise<DryerData> {
  const file = (await readJson<StateFile>(STATE)) ?? {};
  const events = await readEvents();
  const last = file.last ?? null;

  // beurten afleiden uit de toestandswisselingen
  const cycles: DryerCycle[] = [];
  let open: DryerCycle | null = null;
  for (const e of events) {
    if (e.k !== 'state') continue;
    const active = e.s !== null && ACTIVE.has(e.s);
    if (active && !open) {
      open = { start: e.t, end: null, program: e.prog, fase: null, avgW: null, kwh: null, q: null };
      cycles.push(open);
    } else if (!active && open) {
      open.end = e.t;
      open = null;
    }
  }
  const recent = cycles.slice(-MAX_CYCLES);

  // energie per beëindigde beurt schatten; pas als er 40 minuten voorbij zijn (voor de rustige minuten erna) bewaren we de uitkomst
  const key = (c: DryerCycle) => `${c.start}-${c.end}`;
  const todo = recent.filter((c) => c.end !== null && !estimates.has(key(c)));
  if (todo.length) {
    const p1 = await loadP1Range(Math.min(...todo.map((c) => c.start)), Math.max(...todo.map((c) => c.end as number)));
    for (const c of todo) {
      const est = estimateCycle(p1, c.start, c.end as number);
      if (Date.now() > (c.end as number) + SETTLE_MS) estimates.set(key(c), est);
      else if (est) Object.assign(c, { fase: est.fase, avgW: est.avgW, kwh: est.kwh, q: est.q });
    }
  }
  for (const c of recent) {
    const est = c.end === null ? undefined : estimates.get(key(c));
    if (est) Object.assign(c, { fase: est.fase, avgW: est.avgW, kwh: est.kwh, q: est.q });
  }

  // teller-ophogingen die bij geen enkele geziene beurt horen
  const absorbed = new Set<number>();
  const unseen: Array<{ t: number; n: number }> = [];
  for (const e of events) {
    if (e.k !== 'count') continue;
    let left = e.d;
    recent.forEach((c, i) => {
      if (left > 0 && !absorbed.has(i) && e.t >= c.start - TICK_BEFORE_MS && e.t <= (c.end ?? Date.now()) + TICK_AFTER_MS) {
        absorbed.add(i);
        left--;
      }
    });
    if (left > 0) unseen.push({ t: e.t, n: left });
  }

  const running = recent.at(-1)?.end === null ? recent.at(-1) : undefined;
  let live: DryerData['live'] = null;
  if (running && last && Date.now() - last.t < STALE_MS) {
    const p1 = await loadP1Range(running.start, Date.now());
    live = liveWatts(p1, running.start, Date.now());
  }
  const stale = !last || Date.now() - last.t > STALE_MS;
  return {
    configured: configured(),
    now: last
      ? {
          t: last.t,
          stale,
          connected: last.conn === 'connected',
          state: last.state,
          phase: last.phase,
          door: last.door,
          program: last.program,
          running: !!running && !stale,
          remainingMin: running && last.timeToEnd !== null && last.timeToEnd > 0 ? Math.round(last.timeToEnd / 60) : null,
          since: running?.start ?? null,
        }
      : null,
    live,
    model: file.model ?? null,
    pnc: file.pnc ?? null,
    lifetime: last?.counter ?? null,
    since: file.since ?? null,
    error: file.error ?? null,
    cycles: recent,
    unseen,
  };
}

export const dryer = {
  configured,
  start() {
    if (!configured()) return;
    void sample();
    schedule();
  },
  read,
};
