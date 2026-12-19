/*
 * Verkenning van de Electrolux Group API (AEG): welke apparaten heb je, welke eigenschappen kennen ze en wat melden ze nu?
 * Bedoeld om te zien of een AEG-wasdroger energie of alleen status doorgeeft, voordat we er een collector voor bouwen.
 * Alleen lezen: er wordt niets gestuurd of aangepast, niets opgeslagen en er wordt niets vernieuwd.
 *
 * Gebruik (sleutel en token maak je op developer.electrolux.one onder Dashboard, in je lokale .env):
 *   node --env-file-if-exists=.env scripts/electrolux-probe.ts            # lijst van apparaten
 *   node --env-file-if-exists=.env scripts/electrolux-probe.ts droger     # details van apparaten waarvan type, naam of model dat bevat
 *   node --env-file-if-exists=.env scripts/electrolux-probe.ts --alles    # details van alle apparaten
 *
 * Variabelen: AEG_API_KEY en AEG_ACCESS_TOKEN (het JWT-token uit het dashboard). Een verlopen token vernieuwt dit script niet:
 * een refresh-token werkt maar één keer, dus vernieuwen doen we pas in een collector die het nieuwe token ook bewaart.
 * Serienummers, netwerkgegevens en apparaat-id's worden niet volledig getoond.
 */

const BASE = 'https://api.developer.electrolux.one';
const apiKey = process.env.AEG_API_KEY?.trim();
const token = (process.env.AEG_ACCESS_TOKEN ?? process.env.ELECTROLUX_ACCESS_TOKEN ?? process.env.AEG_TOKEN)?.trim();
if (!apiKey || !token) {
  console.error(
    `Zet in je lokale .env: ${!apiKey ? 'AEG_API_KEY' : ''}${!apiKey && !token ? ' en ' : ''}${!token ? 'AEG_ACCESS_TOKEN (het access token uit het dashboard, onder "Get access token")' : ''}.`,
  );
  process.exit(1);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, 'x-api-key': apiKey as string, Accept: 'application/json' } });
  if (!res.ok) {
    const hint =
      res.status === 401 ? ' (access token verlopen of ongeldig: genereer een nieuw token in het dashboard)' : res.status === 403 ? ' (sleutel of token heeft hier geen toegang toe)' : res.status === 429 ? ' (te veel aanroepen, wacht even)' : '';
    throw new Error(`Electrolux ${path.replace(/\/appliances\/[^/]+/, '/appliances/…')}: HTTP ${res.status}${hint}`);
  }
  return (await res.json()) as T;
}

interface Appliance {
  applianceId: string;
  applianceName?: string;
  applianceType?: string;
  created?: string;
}
interface Info {
  applianceInfo?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
}
interface State {
  connectionState?: string;
  status?: string;
  properties?: { reported?: Record<string, unknown> };
}

const mask = (s: string) => (s.length > 8 ? `${s.slice(0, 4)}…${s.slice(-3)}` : '…');
const HIDE = /ssid|serial|mac|\bip\b|address|bssid|password|token/i;
const INTERESTING = /power|energy|consum|watt|kwh|time|remain|end|phase|cycle|program|state|door|progress|start|duration|water/i;

const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

/** platte lijst van pad = waarde, met verborgen sleutels weggelaten */
function flatten(v: unknown, path = '', out: Array<[string, unknown]> = [], depth = 0): Array<[string, unknown]> {
  if (v && typeof v === 'object' && !Array.isArray(v) && depth < 5) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (HIDE.test(k)) continue;
      flatten(x, path ? `${path}.${k}` : k, out, depth + 1);
    }
  } else out.push([path, v]);
  return out;
}

const arg = process.argv[2]?.toLowerCase();
const list = await get<Appliance[]>('/api/v1/appliances');
console.log(`${list.length} apparaten bij deze sleutel:\n`);
for (const a of list) console.log(`- ${a.applianceName ?? '(zonder naam)'}  [${a.applianceType ?? '?'}]  id ${mask(a.applianceId)}${a.created ? `  sinds ${a.created.slice(0, 10)}` : ''}`);
if (list.some((a) => a.applianceId.startsWith('1:') || a.applianceType?.startsWith('DAM_'))) {
  console.log('\n(Eén of meer apparaten gebruiken het DAM-datamodel: de eigenschappen staan dan onder andere namen dan bij oudere apparaten.)');
}

if (!arg) {
  console.log('\nGeef een deel van type, naam of model mee (bijvoorbeeld droger, TD of dryer) of --alles voor de details.');
  process.exit(0);
}

// Het type komt uit de API (TD = tumble dryer, WM = washer), dus ook op info zoeken: model en PNC staan pas in /info.
const infos = new Map<string, Info>();
for (const a of list) infos.set(a.applianceId, await get<Info>(`/api/v1/appliances/${encodeURIComponent(a.applianceId)}/info`));
const picked = list.filter((a) => {
  if (arg === '--alles') return true;
  const i = infos.get(a.applianceId)?.applianceInfo ?? {};
  return `${a.applianceName ?? ''} ${a.applianceType ?? ''} ${Object.values(i).filter((x) => typeof x === 'string').join(' ')}`.toLowerCase().includes(arg);
});
if (!picked.length) {
  console.log(`\nGeen apparaat met "${arg}" in type, naam of model.`);
  process.exit(0);
}

for (const a of picked) {
  const info = infos.get(a.applianceId) ?? {};
  console.log(`\n=== ${a.applianceName ?? a.applianceType} (${mask(a.applianceId)}) ===`);
  const ai = flatten(info.applianceInfo ?? {});
  console.log('\n[info]');
  for (const [k, v] of ai) console.log(`  ${k} = ${short(v)}`);

  const caps = flatten(info.capabilities ?? {}).map(([k]) => k);
  const props = [...new Set((caps.length ? caps : []).map((k) => k.split('.').slice(0, 2).join('.')))];
  console.log(`\n[capabilities: ${props.length} eigenschappen]`);
  const hot = props.filter((p) => INTERESTING.test(p));
  const other = props.filter((p) => !INTERESTING.test(p));
  for (const p of hot) console.log(`  ** ${p}`);
  if (other.length) console.log(`  overig: ${other.join(', ')}`);
  console.log(`  energie of vermogen in de capabilities: ${props.some((p) => /power|energy|consum|watt|kwh/i.test(p)) ? 'JA' : 'nee'}`);

  const state = await get<State>(`/api/v1/appliances/${encodeURIComponent(a.applianceId)}/state`);
  console.log(`\n[status]  verbinding: ${state.connectionState ?? '?'}  status: ${state.status ?? '?'}`);
  for (const [k, v] of flatten(state.properties?.reported ?? {})) {
    const isHot = INTERESTING.test(k);
    if (isHot) console.log(`  ** ${k} = ${short(v)}`);
  }
  const rest = flatten(state.properties?.reported ?? {}).filter(([k]) => !INTERESTING.test(k)).map(([k]) => k);
  if (rest.length) console.log(`  overig: ${rest.join(', ')}`);
}
