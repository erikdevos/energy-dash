/*
 * Verkenning van de SmartThings-API: welke apparaten heb je, welke capabilities hebben ze en wat melden ze nu?
 * Bedoeld om te zien of een Samsung-wasmachine energie of alleen status doorgeeft, voordat we er een collector voor bouwen.
 * Alleen lezen: er wordt niets gestuurd of aangepast, en er wordt niets opgeslagen.
 *
 * Gebruik (token maak je op account.smartthings.com/tokens, alleen leesrechten op apparaten, in je lokale .env):
 *   node --env-file-if-exists=.env scripts/smartthings-probe.ts            # lijst van apparaten
 *   node --env-file-if-exists=.env scripts/smartthings-probe.ts wasmachine # details van apparaten waarvan de naam dat bevat
 *   node --env-file-if-exists=.env scripts/smartthings-probe.ts --alles    # details van alle apparaten
 */

const BASE = 'https://api.smartthings.com/v1';
const token = process.env.SMARTTHINGS_TOKEN?.trim();
if (!token) {
  console.error('Zet SMARTTHINGS_TOKEN in je lokale .env (zie de uitleg bovenaan dit script).');
  process.exit(1);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? ' (token ongeldig, verlopen of zonder leesrechten op apparaten)' : '';
    throw new Error(`SmartThings ${path}: HTTP ${res.status}${hint}`);
  }
  return (await res.json()) as T;
}

interface Device {
  deviceId: string;
  name?: string;
  label?: string;
  deviceTypeName?: string;
  manufacturerName?: string;
  components?: Array<{ id: string; capabilities: Array<{ id: string }> }>;
}
type Status = { components?: Record<string, Record<string, Record<string, { value?: unknown; unit?: string; timestamp?: string }>>> };

// capabilities die voor ons interessant zijn: energie, vermogen, programma en voortgang
const INTERESTING = /power|energy|consum|washer|dryer|operating|remain|cycle|job|progress|course|cleaning/i;

const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 220 ? `${s.slice(0, 220)}…` : s;
};

const arg = process.argv[2]?.toLowerCase();
const { items } = await get<{ items: Device[] }>('/devices');
console.log(`${items.length} apparaten bij dit token:\n`);
for (const d of items) {
  const caps = (d.components ?? []).flatMap((c) => c.capabilities.map((x) => x.id));
  console.log(`- ${d.label ?? d.name ?? '(zonder naam)'}  [${d.deviceTypeName ?? '?'}, ${d.manufacturerName ?? '?'}]  ${caps.length} capabilities`);
}

const picked = items.filter((d) => arg === '--alles' || (arg && `${d.label ?? ''} ${d.name ?? ''} ${d.deviceTypeName ?? ''}`.toLowerCase().includes(arg)));
if (!arg) console.log('\nGeef een deel van de naam mee (of --alles) voor de details van een apparaat.');
else if (!picked.length) console.log(`\nGeen apparaat met "${arg}" in de naam.`);

for (const d of picked) {
  console.log(`\n=== ${d.label ?? d.name} ===`);
  const status = await get<Status>(`/devices/${d.deviceId}/status`);
  for (const [comp, caps] of Object.entries(status.components ?? {})) {
    console.log(`\n[component ${comp}]`);
    for (const [cap, attrs] of Object.entries(caps)) {
      const hot = INTERESTING.test(cap);
      const entries = Object.entries(attrs);
      if (!hot) {
        console.log(`  ${cap}  (${entries.map(([a]) => a).join(', ')})`);
        continue;
      }
      for (const [attr, v] of entries) {
        console.log(`  ** ${cap}.${attr} = ${short(v.value)}${v.unit ? ` ${v.unit}` : ''}${v.timestamp ? `  (${v.timestamp})` : ''}`);
      }
    }
  }
}
