/*
 * Meterstanden per dag (Greenchoice, historisch verbruiksoverzicht) inlezen in data/meterstanden.json (privé, niet in git).
 *
 * Gebruik: npm run import-meterstanden -- pad/naar/jaar1.csv pad/naar/jaar2.csv ...
 * Verwacht kolommen: OpnameDatum;StandNormaal;StandDal;TerugleveringNormaal;TerugleveringDal (puntkomma, hele kWh).
 * Een stand geldt vanaf 00:00 op de OpnameDatum. Bestaande dagen worden overschreven, de rest blijft staan.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const bestanden = process.argv.slice(2);
if (!bestanden.length) {
  console.error('Gebruik: npm run import-meterstanden -- pad/naar/bestand.csv [meer bestanden]');
  process.exit(1);
}

interface Stand {
  datum: string;
  normaal: number;
  dal: number;
  terugNormaal: number;
  terugDal: number;
}

const pad = 'data/meterstanden.json';
let bestaand: { bron: string; standen: Stand[] } = { bron: 'Greenchoice, meterstanden per dag (kWh, hele getallen, stand om 00:00)', standen: [] };
try {
  bestaand = JSON.parse(readFileSync(pad, 'utf8'));
} catch {
  /* nieuw bestand */
}
const map = new Map(bestaand.standen.map((s) => [s.datum, s]));

let gelezen = 0;
for (const bestand of bestanden) {
  const regels = readFileSync(bestand, 'utf8').split(/\r?\n/).filter((r) => r.trim());
  const kop = regels[0].split(';').map((c) => c.trim());
  const need = ['OpnameDatum', 'StandNormaal', 'StandDal', 'TerugleveringNormaal', 'TerugleveringDal'];
  const idx = need.map((n) => kop.indexOf(n));
  if (idx.some((i) => i < 0)) {
    console.error(`${bestand}: kolommen ontbreken. Verwacht: ${need.join(';')}`);
    process.exit(1);
  }
  for (const regel of regels.slice(1)) {
    const c = regel.split(';').map((x) => x.trim());
    const datum = c[idx[0]];
    const n = idx.slice(1).map((i) => Number(c[i]));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || n.some((v) => !Number.isFinite(v))) {
      console.error(`${bestand}: regel overgeslagen: ${regel}`);
      continue;
    }
    map.set(datum, { datum, normaal: n[0], dal: n[1], terugNormaal: n[2], terugDal: n[3] });
    gelezen++;
  }
}

const standen = [...map.values()].sort((a, b) => a.datum.localeCompare(b.datum));
// Controle: standen lopen alleen op, en er mogen geen dagen ontbreken.
const fouten: string[] = [];
for (let i = 1; i < standen.length; i++) {
  const a = standen[i - 1];
  const b = standen[i];
  const dagen = (Date.parse(b.datum) - Date.parse(a.datum)) / 86_400_000;
  if (dagen !== 1) fouten.push(`gat tussen ${a.datum} en ${b.datum}`);
  if (b.normaal < a.normaal || b.dal < a.dal || b.terugNormaal < a.terugNormaal || b.terugDal < a.terugDal) fouten.push(`stand daalt op ${b.datum}`);
}
bestaand.standen = standen;
writeFileSync(pad, JSON.stringify(bestaand));
console.log(`${gelezen} regels gelezen, ${standen.length} dagen in ${pad} (${standen[0]?.datum} t/m ${standen.at(-1)?.datum}).`);
if (fouten.length) console.warn(`Let op: ${fouten.length} opmerkingen, bijvoorbeeld: ${fouten.slice(0, 3).join('; ')}`);
