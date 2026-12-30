/*
 * Volgt hoe lang de elektrische boiler bijverwarmt na het leegtappen en schat daaruit de kWh voor een volle boiler.
 *
 * De boiler hangt op fase L1, samen met een Adax-radiator (pulsen van ongeveer 1,9 kW, om en om aan/uit).
 * Daarom nemen we de onderste omhullende van L1: het minimum over 5 minuutgemiddelden. De pulsen vallen daar tussenuit,
 * wat overblijft is de boiler plus de ruststroom. De ruststroom is de 10e percentiel van L1 tussen 00:00 en 06:00 op de
 * startdag. Het begin staat in data/boiler/meting.json (data/ staat in .gitignore).
 *
 * Gebruik:
 *   node scripts/boiler-meting.ts                          opwarmmeting sinds data/boiler/meting.json
 *   node scripts/boiler-meting.ts nacht [JJJJ-MM-DD] [van] [tot]
 *                                                           stilstandsverlies: bijverwarmblokken in een nacht
 *                                                           (standaard vandaag, 0 tot 6 uur), naast de Adax-uurtellers
 *   node scripts/boiler-meting.ts dagen [aantal]            per dag de bijverwarmblokken van de boiler (zeker en mogelijk),
 *                                                           met dekking van de meting; laatste [aantal] dagen (standaard alle)
 * Alleen lezen; schrijft niets weg.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const modus = process.argv[2] === 'nacht' ? 'nacht' : process.argv[2] === 'dagen' ? 'dagen' : 'opwarmen';
const meting = modus === 'opwarmen' ? (JSON.parse(readFileSync('data/boiler/meting.json', 'utf8')) as { start: string }) : { start: new Date().toISOString() };
const startMs = Date.parse(meting.start);
const dag = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const hm = (ms: number) => new Date(ms).toLocaleTimeString('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit' });

// [t, n, i1, i2, i3, ...] met t in seconden en i1 als gemiddeld vermogen (W) van L1 in die minuut
const lees = (d: string) => {
  const f = `data/p1/minuut/${d}.jsonl`;
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as number[]) : [];
};
type Blok = { s: number; e: number; wh: number; max: number };
// Bijverwarmblokken van de boiler in een reeks P1-minuutrecords: L1 (onderste omhullende, minimum over de laatste vijf
// minuten, alleen records die niet meer dan vijf minuten terug liggen) meer dan 300 W boven de ruststroom (10e percentiel).
function vindBlokken(rows: number[][]): { rust: number; blokken: Blok[] } {
  const env = rows.map((r, i) => Math.min(...rows.slice(Math.max(0, i - 4), i + 1).filter((x) => r[0] - x[0] <= 300).map((x) => x[2])));
  const gesorteerd = [...env].sort((a, b) => a - b);
  const rust = gesorteerd.length ? gesorteerd[Math.floor(gesorteerd.length * 0.1)] : 0;
  const blokken: Blok[] = [];
  let huidig: Blok | null = null;
  env.forEach((v, i) => {
    const t = rows[i][0] * 1000;
    if (v - rust > 300) {
      huidig ??= { s: t, e: t, wh: 0, max: 0 };
      huidig.wh += (v - rust) / 60;
      huidig.e = t;
      huidig.max = Math.max(huidig.max, v);
    } else if (huidig) { blokken.push(huidig); huidig = null; }
  });
  if (huidig) blokken.push(huidig);
  return { rust, blokken };
}

// Adax-uurtotalen: de teller loopt per klokuur op en springt rond :00 terug naar 0, dus het maximum per uur is het uurtotaal.
type Uur = { devices: Record<string, { naam: string; uren: Record<string, number> }> };
const uur: Uur = existsSync('data/adax/uur.json') ? JSON.parse(readFileSync('data/adax/uur.json', 'utf8')) : { devices: {} };
const adaxUur = (uurStart: number) => {
  let totaal = 0;
  for (const d of Object.values(uur.devices)) {
    const w = Object.entries(d.uren).filter(([t]) => Math.floor(Number(t) / 3_600_000) === uurStart).map(([, v]) => v);
    if (w.length) totaal += Math.max(...w);
  }
  return totaal;
};

if (modus === 'nacht') nachtAnalyse();
if (modus === 'dagen') dagenOverzicht();
const startDag = dag(startMs);
// Start en nu kunnen op dezelfde dag vallen: lees elke dag maar één keer.
const dagen = [...new Set([startDag, dag(Date.now())])];
const alle = dagen.flatMap(lees).sort((a, b) => a[0] - b[0]);

const nacht = alle
  .filter((r) => {
    const h = Number(new Date(r[0] * 1000).toLocaleTimeString('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', hour12: false }));
    return dag(r[0] * 1000) === startDag && h < 6;
  })
  .map((r) => r[2])
  .sort((a, b) => a - b);
const rust = nacht.length ? nacht[Math.floor(nacht.length * 0.1)] : 130;

const na = alle.filter((r) => r[0] * 1000 >= startMs - 5 * 60_000);
// Alleen aaneengesloten minuten tellen: een gat van meer dan 3 minuten betekent dat de omhullende daar niet te vertrouwen is.
let kwh = 0;
let gatMin = 0;
const regels: string[] = [];
let laatsteBoven = startMs;
for (let i = 0; i < na.length; i++) {
  const t = na[i][0] * 1000;
  const venster = na.slice(Math.max(0, i - 4), i + 1).filter((r) => t - r[0] * 1000 <= 5 * 60_000);
  const env = Math.min(...venster.map((r) => r[2]));
  const vorige = i > 0 ? na[i - 1][0] * 1000 : t;
  const dt = t - vorige;
  if (t < startMs) continue;
  if (dt > 3 * 60_000) gatMin += Math.round(dt / 60_000);
  else kwh += (Math.max(0, env - rust) * dt) / 3_600_000_000;
  if (env - rust > 300) laatsteBoven = t;
  if (i % 10 === 0) regels.push(`${hm(t)}  L1-ondergrens ${Math.round(env)} W  (boiler ca ${Math.max(0, Math.round(env - rust))} W)`);
}
const nu = Date.now();
const verwarmt = nu - laatsteBoven < 6 * 60_000;
console.log(`Start ${hm(startMs)}, ruststroom L1 ${Math.round(rust)} W, ${na.filter((r) => r[0] * 1000 >= startMs).length} minuutrecords sinds de start.`);
console.log(regels.slice(-12).join('\n'));
console.log(`Tot nu toe ${kwh.toFixed(2)} kWh, ${gatMin ? `met ${gatMin} minuten zonder meting (onderschat)` : 'zonder gaten'}.`);
console.log(verwarmt ? 'De boiler verwarmt nog.' : `Geen verwarming meer sinds ${hm(laatsteBoven)}: einde van de opwarming (of de meting mist data).`);
if (!verwarmt) console.log(`Opwarmduur ongeveer ${Math.round((laatsteBoven - startMs) / 60_000)} minuten.`);

// ---------------------------------------------------------------------------------------------------------------
// Nachtmodus: telt de bijverwarmblokken van de boiler in een venster zonder tapping en legt ze naast de Adax-tellers.
// Aannamen: een blok is L1 (onderste omhullende, minimum over 5 minuten) meer dan 300 W boven de ruststroom, en de
// boiler is ongeveer 0,95 kW. Een blok dat meer Wh heeft dan de beide Adax-radiatoren samen in
// dezelfde klokuren, kan geen radiator zijn: boiler waarschijnlijk. Anders is het onzeker, want de Adax-teller loopt
// een paar minuten achter en een radiator van 1 kW ziet er op L1 hetzelfde uit.

function nachtAnalyse() {
  const arg = process.argv.slice(3);
  const dagArg = /^\d{4}-\d{2}-\d{2}$/.test(arg[0] ?? '') ? arg.shift()! : dag(Date.now());
  const van = Number(arg[0] ?? 0);
  const tot = Number(arg[1] ?? 6);
  const uurVan = (ms: number) => Number(new Date(ms).toLocaleTimeString('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', hour12: false }));
  const venster = lees(dagArg).filter((r) => uurVan(r[0] * 1000) >= van && uurVan(r[0] * 1000) < tot);
  const verwacht = (tot - van) * 60;
  if (venster.length < verwacht * 0.9) console.log(`Let op: ${venster.length} van ${verwacht} minuten aanwezig, het resultaat is een ondergrens.`);
  if (!venster.length) { console.log(`Geen P1-minuutdata voor ${dagArg} tussen ${van} en ${tot} uur.`); process.exit(0); }

  const { rust, blokken } = vindBlokken(venster);

  console.log(`Nacht ${dagArg}, ${van} tot ${tot} uur, ruststroom L1 ${Math.round(rust)} W, ${venster.length} minuutrecords.`);
  let zeker = 0;
  let alles = 0;
  for (const b of blokken) {
    const uren = new Set<number>();
    for (let t = b.s; t <= b.e; t += 60_000) uren.add(Math.floor(t / 3_600_000));
    const adax = [...uren].reduce((a, u) => a + adaxUur(u), 0);
    const boiler = b.wh > adax;
    alles += b.wh;
    if (boiler) zeker += b.wh;
    console.log(`${hm(b.s)} tot ${hm(b.e + 60_000)}  ${Math.round((b.e - b.s) / 60_000) + 1} min  ${Math.round(b.wh)} Wh  max ${Math.round(b.max)} W  Adax in die uren ${Math.round(adax)} Wh  ${boiler ? 'boiler waarschijnlijk' : 'onzeker (kan Adax zijn)'}`);
  }
  if (!blokken.length) console.log('Geen bijverwarmblokken gezien.');
  const uurTot = (tot - van);
  console.log(`Stilstandsverlies: ${Math.round(zeker / uurTot)} W (alleen zekere blokken) tot ${Math.round(alles / uurTot)} W (alle blokken), over ${uurTot} uur.`);
  console.log(`Ter vergelijking: handleiding 36 W, model 315 kWh per jaar (36 W).`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------
// Dagenmodus: per dag de bijverwarmblokken over 24 uur. Een blok telt alleen als het gemiddeld tussen 500 en 1400 W ligt
// (het element is ongeveer 0,95 kW) en minstens 8 minuten duurt; zo vallen koken, waterkoker en Adax-pulsen weg.
// 'Zeker' = meer Wh dan de beide Adax-radiatoren samen in dezelfde klokuren; 'mogelijk' = ook de blokken die een radiator
// kunnen zijn. Het boilerverbruik van de dag ligt dus tussen die twee, en tussen 0 en de dekking: ontbrekende minuten
// maken het resultaat een ondergrens. Blokken over middernacht worden op de dag van hun begin gezien en kunnen worden
// afgekapt.
function dagenOverzicht() {
  const aantal = Number(process.argv[3] ?? 999);
  const dagen = readdirSync('data/p1/minuut').filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, 10)).sort().slice(-aantal);
  const volle: { zeker: number; mogelijk: number }[] = [];
  console.log('dag         dekking  zeker kWh  mogelijk kWh  blokken (zeker=Z, mogelijk=M)');
  for (const d of dagen) {
    const rows = lees(d);
    const dekking = rows.length / 1440;
    const { blokken } = vindBlokken(rows);
    let zeker = 0;
    let mogelijk = 0;
    const regels: string[] = [];
    for (const b of blokken) {
      const min = Math.round((b.e - b.s) / 60_000) + 1;
      const gem = (b.wh / min) * 60;
      if (min < 8 || gem < 500 || gem > 1400) continue;
      const uren = new Set<number>();
      for (let t = b.s; t <= b.e; t += 60_000) uren.add(Math.floor(t / 3_600_000));
      const adax = [...uren].reduce((a, u) => a + adaxUur(u), 0);
      const z = b.wh > adax;
      mogelijk += b.wh;
      if (z) zeker += b.wh;
      regels.push(`${hm(b.s)}-${hm(b.e + 60_000)} ${(b.wh / 1000).toFixed(1)}${z ? 'Z' : 'M'}`);
    }
    if (dekking >= 0.9) volle.push({ zeker, mogelijk });
    console.log(`${d}  ${String(Math.round(dekking * 100)).padStart(5)}%  ${(zeker / 1000).toFixed(1).padStart(9)}  ${(mogelijk / 1000).toFixed(1).padStart(12)}  ${regels.join(' ') || '-'}`);
  }
  if (volle.length) {
    const gem = (k: 'zeker' | 'mogelijk') => (volle.reduce((a, x) => a + x[k], 0) / volle.length / 1000).toFixed(1);
    console.log(`\nGemiddeld over ${volle.length} dagen met minstens 90% dekking: ${gem('zeker')} kWh (zeker) tot ${gem('mogelijk')} kWh (mogelijk) per dag.`);
  } else console.log('\nGeen dag met minstens 90% dekking: het gemiddelde is niet te geven.');
  console.log('Ter vergelijking: model 1.170 kWh per jaar (3,2 kWh per dag, incl. stilstand).');
  process.exit(0);
}
