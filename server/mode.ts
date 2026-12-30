import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from './cache.ts';

/*
 * Staat er eigen data? Zo nee, dan toont het dashboard de demo met verzonnen data.
 * Eigen data is: een koppeling in .env (meter, Adax, SolarEdge, thuisbatterij), een eigen dataset in data/ (nota's, maanden, meterstanden,
 * dagen, aanbiedingen, apparaten, SolarEdge-token) of opgeslagen meterdata. De voorbeeldbestanden *.mock.json en
 * data/leveranciers.json (openbare marktgegevens) tellen niet mee. ENERGY_DEMO=1 dwingt de demo af, ook met eigen data.
 */

const ENV_KEYS = ['CHARGEE_HOST', 'ADAX_CLIENT_ID', 'SOLAREDGE_CLIENT_ID', 'INDEVOLT_HOST'];
const FILES = ['jaarnotas.json', 'maanden.json', 'dagen.json', 'meterstanden.json', 'aanbiedingen.json', 'apparaten.json', 'solaredge-token.json'];
const DIRS = ['p1', 'jaarnotas', 'adax'];

const exists = async (p: string) => stat(p).then(() => true, () => false);
const nonEmptyDir = async (p: string) => readdir(p).then((l) => l.some((f) => !f.startsWith('.')), () => false);

export interface ModeInfo {
  demo: boolean;
  reason: 'forced' | 'auto' | null;
  /** welke soorten eigen data gevonden zijn (alleen namen, nooit inhoud) */
  found: string[];
}

export async function getMode(): Promise<ModeInfo> {
  const found: string[] = [];
  for (const k of ENV_KEYS) if (process.env[k]?.trim()) found.push(`.env: ${k}`);
  for (const f of FILES) if (await exists(join(DATA_DIR, f))) found.push(`data/${f}`);
  for (const d of DIRS) if (await nonEmptyDir(join(DATA_DIR, d))) found.push(`data/${d}/`);
  if (process.env.ENERGY_DEMO === '1') return { demo: true, reason: 'forced', found };
  return found.length ? { demo: false, reason: null, found } : { demo: true, reason: 'auto', found };
}
