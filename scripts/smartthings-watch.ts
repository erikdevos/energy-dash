/*
 * Volgt de Samsung-wasmachine via SmartThings met een persoonlijk token (24 uur geldig) en bewaart elke verandering in
 * data/samsung/watch.jsonl (privé, niet in git). Bedoeld om vast te stellen in welke eenheid de energiemeting staat en
 * hoeveel een wasbeurt kost, voordat we beslissen over een permanente koppeling.
 *
 * Gebruik (token in je lokale .env als SMARTTHINGS_TOKEN):
 *   node --env-file-if-exists=.env scripts/smartthings-watch.ts
 * Stopt vanzelf zodra SmartThings het token afwijst (verlopen). Alleen lezen: er wordt niets naar het apparaat gestuurd.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const BASE = 'https://api.smartthings.com/v1';
const token = process.env.SMARTTHINGS_TOKEN?.trim();
if (!token) {
  console.error('Zet SMARTTHINGS_TOKEN in je lokale .env.');
  process.exit(1);
}
const EVERY_MS = 2 * 60_000;
const DIR = join(process.cwd(), 'data', 'samsung');
const FILE = join(DIR, 'watch.jsonl');

class Rejected extends Error {}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 403) throw new Rejected(`HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

type Attr = { value?: unknown; timestamp?: string };
type Status = { components?: { main?: Record<string, Record<string, Attr>> } };
interface Device {
  deviceId: string;
  label?: string;
  name?: string;
  components?: Array<{ capabilities: Array<{ id: string }> }>;
}

const { items } = await get<{ items: Device[] }>('/devices');
const washer = items.find((d) => d.components?.some((c) => c.capabilities.some((x) => x.id === 'washerOperatingState')));
if (!washer) {
  console.error('Geen wasmachine gevonden bij dit token.');
  process.exit(1);
}
await mkdir(DIR, { recursive: true });
console.log(`${new Date().toISOString()} Volg "${washer.label ?? washer.name}" elke ${EVERY_MS / 60_000} minuten; schrijft naar data/samsung/watch.jsonl`);

let last = '';
let errors = 0;
for (;;) {
  try {
    const st = (await get<Status>(`/devices/${washer.deviceId}/status`)).components?.main ?? {};
    const a = (cap: string, attr: string) => st[cap]?.[attr];
    const pc = a('powerConsumptionReport', 'powerConsumption');
    const row = {
      state: a('washerOperatingState', 'machineState')?.value,
      job: a('washerOperatingState', 'washerJobState')?.value,
      op: a('samsungce.washerOperatingState', 'operatingState')?.value,
      phase: a('samsungce.washerOperatingState', 'washerJobPhase')?.value,
      progress: a('samsungce.washerOperatingState', 'progress')?.value,
      remaining: a('samsungce.washerOperatingState', 'remainingTime')?.value,
      done: a('washerOperatingState', 'completionTime')?.value,
      cycle: a('samsungce.washerCycle', 'washerCycle')?.value,
      temp: a('custom.washerWaterTemperature', 'washerWaterTemperature')?.value,
      pc: pc?.value,
      pcAt: pc?.timestamp,
    };
    const key = JSON.stringify(row);
    if (key !== last) {
      last = key;
      await appendFile(FILE, `${JSON.stringify({ t: new Date().toISOString(), ...row })}\n`);
      const e = (row.pc ?? {}) as Record<string, unknown>;
      console.log(`${new Date().toISOString()} ${row.state}/${row.op} ${row.progress ?? '-'}% energy=${e.energy} delta=${e.deltaEnergy} power=${e.power}`);
    }
    errors = 0;
  } catch (e) {
    if (e instanceof Rejected) {
      console.log(`${new Date().toISOString()} SmartThings wijst het token af (${e.message}); waarschijnlijk verlopen. Gestopt.`);
      break;
    }
    errors++;
    console.error(`${new Date().toISOString()} fout (${errors}): ${e instanceof Error ? e.message : String(e)}`);
    if (errors >= 30) break;
  }
  await new Promise((r) => setTimeout(r, EVERY_MS));
}
