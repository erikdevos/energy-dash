/*
 * Volgt de AEG-wasdroger via de Electrolux Group API en bewaart elke verandering in data/electrolux/watch.jsonl
 * (privé, niet in git). Bedoeld om te zien wat de droger tijdens een droogbeurt meldt (status, fase, eindtijd, lading,
 * econiveau) en wanneer een beurt start en eindigt, voordat we er een collector voor bouwen.
 *
 * Gebruik (sleutel en access token in je lokale .env als AEG_API_KEY en AEG_ACCESS_TOKEN):
 *   node --env-file-if-exists=.env scripts/electrolux-watch.ts
 * Elke minuut een aanroep (1.440 per dag, de gratis limiet is 5.000). Stopt vanzelf zodra het token wordt afgewezen.
 * Alleen lezen: er wordt niets naar de droger gestuurd en er wordt niets vernieuwd (een refresh-token werkt maar één keer).
 * De eerste regel bevat alle eigenschappen; daarna staat er per regel alleen wat er veranderd is, als [oud, nieuw].
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const BASE = 'https://api.developer.electrolux.one';
const apiKey = process.env.AEG_API_KEY?.trim();
const token = (process.env.AEG_ACCESS_TOKEN ?? process.env.ELECTROLUX_ACCESS_TOKEN ?? process.env.AEG_TOKEN)?.trim();
if (!apiKey || !token) {
  console.error('Zet AEG_API_KEY en AEG_ACCESS_TOKEN in je lokale .env.');
  process.exit(1);
}
const EVERY_MS = 60_000;
const RATE_LIMIT_WAIT_MS = 5 * 60_000;
const DIR = join(process.cwd(), 'data', 'electrolux');
const FILE = join(DIR, 'watch.jsonl');
// niet bewaren: persoonlijke of netwerkgegevens, en waarden die alleen ruis geven
const SKIP = /ssid|serial|mac|\bip\b|address|bssid|password|token|linkQuality|niuSw|autoLocalTimeOffset|timeZoneDatabaseName/i;
// wat we op het scherm tonen als het verandert
const SHOW = /applianceState|cyclePhase|doorState|timeToEnd|startTime|stopTime|programUID|dryingTime|LoadWeight|ecoLevel|totalCycleCounter|applianceTotalWorkingTime|alerts|connectivityState|remoteControl|status/i;

class Rejected extends Error {}
class RateLimited extends Error {}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, 'x-api-key': apiKey as string, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 403) throw new Rejected(`HTTP ${res.status}`);
  if (res.status === 429) throw new RateLimited('HTTP 429');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface Appliance {
  applianceId: string;
  applianceName?: string;
  applianceType?: string;
}
interface State {
  connectionState?: string;
  status?: string;
  properties?: { reported?: Record<string, unknown> };
}

function flatten(v: unknown, path = '', out: Record<string, unknown> = {}, depth = 0): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v) && depth < 5) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SKIP.test(k)) continue;
      flatten(x, path ? `${path}.${k}` : k, out, depth + 1);
    }
  } else out[path] = v;
  return out;
}

const dryer = (await get<Appliance[]>('/api/v1/appliances')).find((a) => a.applianceType === 'TD');
if (!dryer) {
  console.error('Geen wasdroger (type TD) gevonden bij deze sleutel.');
  process.exit(1);
}
await mkdir(DIR, { recursive: true });
console.log(`${new Date().toISOString()} Volg "${dryer.applianceName ?? 'droger'}" elke minuut; schrijft naar data/electrolux/watch.jsonl`);

let prev: Record<string, unknown> | null = null;
let errors = 0;
for (;;) {
  let wait = EVERY_MS;
  try {
    const st = await get<State>(`/api/v1/appliances/${encodeURIComponent(dryer.applianceId)}/state`);
    const now = flatten({ connectionState: st.connectionState, status: st.status, ...(st.properties?.reported ?? {}) });
    const t = new Date().toISOString();
    if (!prev) {
      await appendFile(FILE, `${JSON.stringify({ t, snapshot: now })}\n`);
      const show = Object.entries(now).filter(([k]) => SHOW.test(k) && !/cycleMemory/.test(k));
      console.log(`${t} begin: ${show.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`);
    } else {
      const ch: Record<string, [unknown, unknown]> = {};
      for (const k of new Set([...Object.keys(prev), ...Object.keys(now)])) {
        if (JSON.stringify(prev[k]) !== JSON.stringify(now[k])) ch[k] = [prev[k], now[k]];
      }
      if (Object.keys(ch).length) {
        await appendFile(FILE, `${JSON.stringify({ t, ch })}\n`);
        const show = Object.entries(ch).filter(([k]) => SHOW.test(k));
        console.log(`${t} ${show.length ? show.map(([k, [a, b]]) => `${k}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`).join('  ') : `${Object.keys(ch).length} overige wijzigingen`}`);
      }
    }
    prev = now;
    errors = 0;
  } catch (e) {
    if (e instanceof Rejected) {
      console.log(`${new Date().toISOString()} Electrolux wijst het token af (${e.message}); waarschijnlijk verlopen. Gestopt.`);
      break;
    }
    if (e instanceof RateLimited) {
      wait = RATE_LIMIT_WAIT_MS;
      console.error(`${new Date().toISOString()} te veel aanroepen (429), wacht ${RATE_LIMIT_WAIT_MS / 60_000} minuten`);
    } else {
      errors++;
      console.error(`${new Date().toISOString()} fout (${errors}): ${e instanceof Error ? e.message : String(e)}`);
      if (errors >= 30) break;
    }
  }
  await new Promise((r) => setTimeout(r, wait));
}
