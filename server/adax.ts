import { appendFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readJson, writeJson } from './cache.ts';
import { estimateGaps } from './adaxestimate.ts';

/*
 * Adax Wi-Fi radiatoren via de Remote Client API (cloud).
 * Docs: https://adax.no/?p=43872. Credentials maak je in de Adax-app onder Account, "Remote user client API".
 * De API geeft per ruimte het verbruik per dag (04:00 tot 04:00) van de afgelopen week. We bewaren dat lokaal, zodat
 * de geschiedenis groeit en een paar dagen dat de server uit stond, vanzelf worden bijgevuld.
 */

const BASE = 'https://api-1.adax.no/client-api';
const STORE = join(DATA_DIR, 'adax', 'hourly.json');
const RAW = join(DATA_DIR, 'adax', 'last-content.json');
const SYNC_MS = 6 * 3600_000;
// De energy_log geeft in de praktijk alleen dagtotalen (04:00 tot 04:00), ondanks wat de documentatie zegt.
// Per uur zit er wel in /content?withEnergy=1: het verbruik van het huidige klokuur tot nu toe per radiator (energyWh bij energyTime).
// De waarde loopt dus op binnen het uur en begint op het hele uur opnieuw bij ongeveer 0. De cloud ververst hem maar om de paar minuten
// (energyTime is soms ruim 4 minuten oud), dus we vragen hem elke minuut op en bewaren elke nieuwe waarde met zijn eigen tijdstip.
const HOURLY = join(DATA_DIR, 'adax', 'uur.json');
// Klimaat (kamertemperatuur en ingestelde temperatuur) per meting, append-only: één regel per ruimte per meting,
// [tijd in ms, ruimte-id, temperatuur, ingesteld, verwarming aan] in honderdsten graden, per maand een bestand.
const CLIMATE_DIR = join(DATA_DIR, 'adax', 'klimaat');
const QUARTER = 15 * 60_000;
const HOUR = 3_600_000;
// We meten elke minuut, net vóór de hele minuut. Daarbij zitten ook de metingen net vóór het einde van elk kwartier en uur: de waarde
// begint om het hele uur opnieuw, dus een meting vlak ervoor mist vrijwel niets.
const SAMPLE_EVERY_MS = 60_000;
const SAMPLE_LEAD_MS = 10_000;
// Draaien er meer processen tegelijk (dashboard en collector), dan meet er per minuut maar één: wie als eerste een bestand
// voor die minuut aanmaakt, mag meten. Zo blijft het aantal aanroepen bij Adax op één per minuut.
const CLAIM_DIR = join(DATA_DIR, 'adax', 'claim');
// Geeft Adax een 429 (te veel aanroepen), dan wachten we een tijd met meten.
const BACKOFF_MS = 10 * 60_000;
// Het klimaat bewaren we alleen bij een verandering, en anders om de vijf minuten.
const CLIMATE_EVERY_MS = 5 * 60_000;

interface StoredHourly {
  /** per radiator (apparaat-id); optellen per ruimte gebeurt bij het lezen */
  devices: Record<string, { roomId: string; naam: string; uren: Record<string, number> }>;
}

interface Stored {
  rooms: Record<string, { naam: string; uren: Record<string, number> }>;
  lastSync: string | null;
}

export interface AdaxResponse {
  configured: boolean;
  lastSync: string | null;
  error: string | null;
  rooms: Array<{ id: string; naam: string; uren: Array<[number, number]> }>;
  /** verbruik per klokuur (begin van het uur in ms, Wh) per ruimte, vanaf de eerste keer dat we dit bijhouden; het lopende uur is nog niet compleet */
  uur: Array<{ id: string; naam: string; punten: Array<[number, number]> }>;
}

let token: { access: string; expires: number } | null = null;
let error: string | null = null;
let syncing: Promise<void> | null = null;

const creds = () => ({ id: process.env.ADAX_CLIENT_ID?.trim(), secret: process.env.ADAX_CLIENT_SECRET?.trim() });
const configured = () => Boolean(creds().id && creds().secret);

let authenticating: Promise<string> | null = null;

/** Maar één inlogpoging tegelijk: sync en uurmeting starten tegelijk en vroegen anders elk een eigen token aan. */
function authenticate(): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return Promise.resolve(token.access);
  authenticating ??= login().finally(() => {
    authenticating = null;
  });
  return authenticating;
}

async function login(): Promise<string> {
  const { id, secret } = creds();
  const body = new URLSearchParams({ grant_type: 'password', username: id ?? '', password: secret ?? '' });
  // de documentatie noemt zowel /auth/ als /auth/token; we proberen beide
  let res = await fetch(`${BASE}/auth/token`, { method: 'POST', body });
  if (res.status === 404) res = await fetch(`${BASE}/auth/`, { method: 'POST', body });
  if (!res.ok) throw new Error(`Adax inloggen mislukt (${res.status}). Controleer ADAX_CLIENT_ID en ADAX_CLIENT_SECRET.`);
  const j = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new Error('Adax gaf geen token terug.');
  token = { access: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return token.access;
}

async function call<T>(path: string): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${await authenticate()}` } });
    if (res.status === 401 && attempt === 0) {
      token = null;
      continue;
    }
    if (!res.ok) throw new Error(`Adax ${path}: ${res.status}`);
    const body = (await res.json()) as T | null;
    if (body === null || typeof body !== 'object') throw new Error(`Adax ${path}: leeg antwoord`);
    return body;
  }
  throw new Error(`Adax ${path}: niet toegestaan`);
}

interface Room {
  id: string | number;
  name?: string;
  /** honderdsten graden Celsius */
  temperature?: number;
  targetTemperature?: number;
  heatingEnabled?: boolean;
}

/** De vorm van /content is niet in detail gedocumenteerd, dus lees ruimtes defensief. */
function parseRooms(content: unknown): Room[] {
  const c = content as { rooms?: Room[] } | undefined;
  return Array.isArray(c?.rooms) ? c.rooms.filter((r) => r && r.id !== undefined) : [];
}

const toMs = (t: number) => (t < 1e11 ? t * 1000 : t);

async function sync(): Promise<void> {
  const stored = (await readJson<Stored>(STORE)) ?? { rooms: {}, lastSync: null };
  const content = await call<unknown>('/rest/v1/content/?withEnergy=1');
  await writeJson(RAW, content); // alleen voor het controleren van de structuur; staat in .gitignore
  for (const room of parseRooms(content)) {
    const id = String(room.id);
    const log = await call<{ points?: Array<{ fromTime: number; energyWh: number }> }>(`/rest/v1/energy_log/${id}`);
    const entry = (stored.rooms[id] ??= { naam: room.name ?? `Ruimte ${id}`, uren: {} });
    entry.naam = room.name ?? entry.naam;
    for (const p of log.points ?? []) {
      if (typeof p.fromTime === 'number' && typeof p.energyWh === 'number') entry.uren[String(toMs(p.fromTime))] = p.energyWh;
    }
  }
  stored.lastSync = new Date().toISOString();
  await writeJson(STORE, stored);
}

let hourlyBusy = false;

const lastClimate = new Map<string, { key: string; at: number }>();

async function appendClimate(rooms: Room[]): Promise<void> {
  const now = Date.now();
  const lines: string[] = [];
  for (const r of rooms) {
    if (typeof r.temperature !== 'number') continue;
    const id = String(r.id);
    const key = `${r.temperature}|${r.targetTemperature ?? ''}|${r.heatingEnabled ? 1 : 0}`;
    const prev = lastClimate.get(id);
    if (prev && prev.key === key && now - prev.at < CLIMATE_EVERY_MS) continue;
    lastClimate.set(id, { key, at: now });
    lines.push(JSON.stringify([now, id, r.temperature, r.targetTemperature ?? null, r.heatingEnabled ? 1 : 0]));
  }
  if (!lines.length) return;
  await mkdir(CLIMATE_DIR, { recursive: true });
  await appendFile(join(CLIMATE_DIR, `${new Date(now).toISOString().slice(0, 7)}.jsonl`), `${lines.join('\n')}\n`);
}

/** Mag dit proces deze minuut meten? Eén proces per minuut: het eerste dat het claimbestand aanmaakt. */
async function claimSlot(slot: number): Promise<boolean> {
  try {
    await mkdir(CLAIM_DIR, { recursive: true });
    await writeFile(join(CLAIM_DIR, String(slot)), String(process.pid), { flag: 'wx' });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'EEXIST'; // andere fouten (schijf vol e.d.) houden het meten niet tegen
  }
  // oude claims opruimen
  void readdir(CLAIM_DIR)
    .then((files) => Promise.all(files.filter((f) => Number(f) < slot - 30).map((f) => unlink(join(CLAIM_DIR, f)).catch(() => undefined))))
    .catch(() => undefined);
  return true;
}

let backoffUntil = 0;

/** Plant de volgende meting net vóór de eerstvolgende hele minuut. Telt elke keer opnieuw, dus na slaapstand loopt het vanzelf weer synchroon. */
function scheduleSample(): void {
  const now = Date.now();
  const next = Math.ceil((now + SAMPLE_LEAD_MS + 2000) / SAMPLE_EVERY_MS) * SAMPLE_EVERY_MS - SAMPLE_LEAD_MS;
  setTimeout(() => {
    scheduleSample();
    if (Date.now() < backoffUntil) return;
    void claimSlot(Math.round((Date.now() + SAMPLE_LEAD_MS) / SAMPLE_EVERY_MS)).then((mine) => {
      if (mine) void sampleHourly();
    });
  }, next - now).unref();
}

async function sampleHourly(): Promise<void> {
  if (hourlyBusy) return;
  hourlyBusy = true;
  try {
    const content = await call<{ rooms?: Room[]; devices?: Array<{ id: string | number; roomId: string | number; energyTime?: number; energyWh?: number }> }>(
      '/rest/v1/content/?withEnergy=1',
    );
    const rooms = parseRooms(content);
    const stored = (await readJson<StoredHourly>(HOURLY)) ?? { devices: {} };
    let changed = false;
    for (const d of content.devices ?? []) {
      if (typeof d.energyTime !== 'number' || typeof d.energyWh !== 'number') continue;
      const roomId = String(d.roomId);
      const naam = rooms.find((r) => String(r.id) === roomId)?.name ?? `Ruimte ${roomId}`;
      const entry = (stored.devices[String(d.id)] ??= { roomId, naam, uren: {} });
      entry.roomId = roomId;
      entry.naam = naam;
      const key = String(toMs(d.energyTime));
      if (entry.uren[key] !== d.energyWh) {
        entry.uren[key] = d.energyWh;
        changed = true;
      }
    }
    if (changed) await writeJson(HOURLY, stored);
    await appendClimate(rooms);
  } catch (e) {
    const oorzaak = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : '';
    if (e instanceof Error && /\b429\b/.test(e.message)) {
      backoffUntil = Date.now() + BACKOFF_MS;
      console.error(`${new Date().toISOString()} Adax meldt te veel aanroepen (429): ${BACKOFF_MS / 60_000} minuten geen uurmetingen.`);
    }
    console.error(`${new Date().toISOString()} Adax uurverbruik: ${e instanceof Error ? e.message : String(e)}${oorzaak}`);
  } finally {
    hourlyBusy = false;
  }
}

function runSync(): Promise<void> {
  syncing ??= sync()
    .then(() => {
      error = null;
    })
    .catch((e: unknown) => {
      error = e instanceof Error ? e.message : String(e);
      console.error(error);
    })
    .finally(() => {
      syncing = null;
    });
  return syncing;
}

/** Per ruimte en klokuur: de hoogste waarde van de radiatoren in dat uur, opgeteld (begin van het uur in ms, Wh). */
function hourlyByRoom(h: StoredHourly | null): AdaxResponse['uur'] {
  const byRoom = new Map<string, { naam: string; punten: Map<number, number> }>();
  for (const d of Object.values(h?.devices ?? {})) {
    const room = byRoom.get(d.roomId) ?? { naam: d.naam, punten: new Map<number, number>() };
    // eerst per uur de hoogste waarde van dit apparaat (de waarde loopt op binnen het uur), dan optellen over de apparaten van de ruimte
    const perHour = new Map<number, number>();
    for (const [t, wh] of Object.entries(d.uren)) {
      const hour = hourOfSample(Number(t), wh);
      perHour.set(hour, Math.max(perHour.get(hour) ?? 0, wh));
    }
    for (const [hour, wh] of perHour) room.punten.set(hour, (room.punten.get(hour) ?? 0) + wh);
    byRoom.set(d.roomId, room);
  }
  return [...byRoom].map(([id, r]) => ({ id, naam: r.naam, punten: [...r.punten].sort((a, b) => a[0] - b[0]) }));
}

export interface AdaxQuarters {
  configured: boolean;
  /** begin van het eerste kwartier (ms, UTC); alle reeksen lopen per kwartier door tot en met het lopende kwartier */
  from: number;
  n: number;
  /** tijd van de laatste meting van de radiatoren (ms), of null */
  lastSample: number | null;
  rooms: Array<{
    id: string;
    naam: string;
    /** Wh in dat kwartier; null = niet bekend */
    wh: Array<number | null>;
    /** per kwartier één teken: m = gemeten, g = afgeleid uit een meting eerder en later in hetzelfde uur, - = niet bekend */
    st: string;
    /** Wh in dat kwartier als schatting, alleen waar wh null is en er genoeg is om op te baseren; los van de metingen */
    est: Array<number | null>;
    /** per kwartier één teken: d = schatting uit het dagtotaal van Adax, p = schatting uit het gebruikelijke dagverloop, - = geen schatting */
    es: string;
    /** gemiddelde kamertemperatuur en ingestelde temperatuur (°C) in dat kwartier, null = geen meting */
    temp: Array<number | null>;
    doel: Array<number | null>;
  }>;
}

const NEAR_MS = 30_000;
const MAX_QUARTERS = 400 * 96;
// Een radiator trekt nooit meer dan dit (W). De teller van Adax springt soms pas enkele minuten na het hele uur terug naar nul:
// een meting vlak na het uur met meer energie dan in die paar minuten kan, hoort bij het uur ervoor.
const MAX_RADIATOR_W = 2500;
const LATE_RESET_MS = 10 * 60_000;

/** Bij welk klokuur hoort deze meting: het uur waarin hij genomen is, of het uur ervoor bij een late terugstelling van de teller. */
function hourOfSample(t: number, wh: number): number {
  const hour = Math.floor(t / HOUR) * HOUR;
  return t - hour < LATE_RESET_MS && wh > (MAX_RADIATOR_W * (t - hour)) / HOUR + 30 ? hour - HOUR : hour;
}

/** Opgelopen verbruik (Wh) sinds het begin van het uur op tijdstip t, uit de metingen van dat uur. exact = er is een meting binnen 30 seconden. */
function cumulativeAt(points: Array<[number, number]>, t: number): { v: number; exact: boolean } | null {
  let nearest: [number, number] | null = null;
  for (const p of points) if (Math.abs(p[0] - t) <= NEAR_MS && (!nearest || Math.abs(p[0] - t) < Math.abs(nearest[0] - t))) nearest = p;
  if (nearest) return { v: nearest[1], exact: true };
  let before: [number, number] | null = null;
  let after: [number, number] | null = null;
  for (const p of points) {
    if (p[0] <= t) before = p;
    else if (!after) after = p;
  }
  if (!before || !after) return null;
  return { v: before[1] + ((t - before[0]) / (after[0] - before[0])) * (after[1] - before[1]), exact: false };
}

/** Per radiator: de vier kwartieren van elk uur waarvan we metingen hebben. */
function deviceQuarters(uren: Record<string, number>): Map<number, Array<{ wh: number; exact: boolean } | null>> {
  const byHour = new Map<number, Array<[number, number]>>();
  for (const [t, wh] of Object.entries(uren)) {
    const hour = hourOfSample(Number(t), wh);
    // een late meting van het vorige uur telt als de stand aan het einde van dat uur
    (byHour.get(hour) ?? byHour.set(hour, []).get(hour)!).push([Math.min(Number(t), hour + HOUR), wh]);
  }
  const out = new Map<number, Array<{ wh: number; exact: boolean } | null>>();
  for (const [hour, samples] of byHour) {
    samples.sort((a, b) => a[0] - b[0]);
    // het begin van het uur is exact nul; de teller loopt alleen op
    const points: Array<[number, number]> = [[hour, 0]];
    let top = 0;
    for (const [t, wh] of samples) {
      top = Math.max(top, wh);
      points.push([t, top]);
    }
    const quarters: Array<{ wh: number; exact: boolean } | null> = [];
    for (let j = 0; j < 4; j++) {
      const a = cumulativeAt(points, hour + j * QUARTER);
      const b = cumulativeAt(points, hour + (j + 1) * QUARTER);
      quarters.push(a && b ? { wh: Math.max(0, b.v - a.v), exact: a.exact && b.exact } : null);
    }
    out.set(hour, quarters);
  }
  return out;
}

async function readClimate(): Promise<Map<string, Map<number, { t: number; d: number; n: number }>>> {
  const perRoom = new Map<string, Map<number, { t: number; d: number; n: number }>>();
  let files: string[] = [];
  try {
    files = (await readdir(CLIMATE_DIR)).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
  } catch {
    return perRoom;
  }
  for (const f of files) {
    for (const line of (await readFile(join(CLIMATE_DIR, f), 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      try {
        const [t, id, temp, target] = JSON.parse(line) as [number, string, number, number | null];
        const q = Math.floor(t / QUARTER);
        const room = perRoom.get(id) ?? perRoom.set(id, new Map()).get(id)!;
        const c = room.get(q) ?? { t: 0, d: 0, n: 0 };
        c.t += temp / 100;
        c.d += (target ?? temp) / 100;
        c.n++;
        room.set(q, c);
      } catch {
        /* regel overslaan */
      }
    }
  }
  return perRoom;
}

async function readQuarters(): Promise<AdaxQuarters> {
  const hourly = await readJson<StoredHourly>(HOURLY);
  const climate = await readClimate();
  const now = Date.now();
  const empty: AdaxQuarters = { configured: configured(), from: Math.floor(now / QUARTER) * QUARTER, n: 0, lastSample: null, rooms: [] };
  const devices = Object.values(hourly?.devices ?? {});
  if (!devices.length) return empty;

  const perDevice = devices.map((d) => ({ roomId: d.roomId, naam: d.naam, quarters: deviceQuarters(d.uren) }));
  let first = Infinity;
  let last = 0;
  for (const d of devices) {
    for (const t of Object.keys(d.uren)) {
      first = Math.min(first, Number(t));
      last = Math.max(last, Number(t));
    }
  }
  const lastQuarter = Math.floor(now / QUARTER);
  const firstQuarter = Math.max(Math.floor(first / HOUR) * (HOUR / QUARTER), lastQuarter - MAX_QUARTERS + 1);
  const n = lastQuarter - firstQuarter + 1;

  const rooms = new Map<string, { naam: string; devices: typeof perDevice }>();
  for (const d of perDevice) (rooms.get(d.roomId) ?? rooms.set(d.roomId, { naam: d.naam, devices: [] }).get(d.roomId)!).devices.push(d);

  const outRooms: AdaxQuarters['rooms'] = [];
  for (const [id, room] of rooms) {
    const wh: Array<number | null> = new Array(n).fill(null);
    const st: string[] = new Array(n).fill('-');
    for (let i = 0; i < n; i++) {
      const hour = Math.floor((firstQuarter + i) / 4) * HOUR;
      const j = (firstQuarter + i) % 4;
      let sum = 0;
      let all = true;
      let exact = true;
      for (const d of room.devices) {
        const q = d.quarters.get(hour)?.[j];
        if (!q) {
          all = false;
          break;
        }
        sum += q.wh;
        exact &&= q.exact;
      }
      if (all) {
        wh[i] = Math.round(sum * 10) / 10;
        st[i] = exact ? 'm' : 'g';
      }
    }
    const c = climate.get(id);
    const temp: Array<number | null> = new Array(n).fill(null);
    const doel: Array<number | null> = new Array(n).fill(null);
    if (c) {
      for (let i = 0; i < n; i++) {
        const v = c.get(firstQuarter + i);
        if (v) {
          temp[i] = Math.round((v.t / v.n) * 100) / 100;
          doel[i] = Math.round((v.d / v.n) * 100) / 100;
        }
      }
    }
    outRooms.push({ id, naam: room.naam, wh, st: st.join(''), est: [], es: '', temp, doel });
  }
  const stored = await readJson<Stored>(STORE);
  const estimates = estimateGaps({
    from: firstQuarter * QUARTER,
    n,
    currentQuarter: lastQuarter * QUARTER,
    rooms: outRooms.map((r) => ({ id: r.id, wh: r.wh })),
    dayTotals: new Map(Object.entries(stored?.rooms ?? {}).map(([id, r]) => [id, Object.entries(r.uren).map(([t, v]) => [Number(t), v] as [number, number])])),
    totalsAt: stored?.lastSync ? Date.parse(stored.lastSync) : null,
  });
  for (const r of outRooms) {
    const e = estimates.get(r.id);
    r.est = e?.est ?? new Array(n).fill(null);
    r.es = e?.es ?? '-'.repeat(n);
  }
  return { configured: configured(), from: firstQuarter * QUARTER, n, lastSample: last || null, rooms: outRooms };
}

export const adax = {
  configured,
  start() {
    if (!configured()) return;
    void runSync();
    setInterval(() => void runSync(), SYNC_MS).unref();
    void sampleHourly();
    scheduleSample();
  },
  quarters: readQuarters,
  async read(): Promise<AdaxResponse> {
    const stored = await readJson<Stored>(STORE);
    const hourly = await readJson<StoredHourly>(HOURLY);
    return {
      configured: configured(),
      lastSync: stored?.lastSync ?? null,
      error,
      rooms: Object.entries(stored?.rooms ?? {}).map(([id, r]) => ({
        id,
        naam: r.naam,
        uren: Object.entries(r.uren)
          .map(([t, wh]) => [Number(t), wh] as [number, number])
          .sort((a, b) => a[0] - b[0]),
      })),
      uur: hourlyByRoom(hourly),
    };
  },
};
