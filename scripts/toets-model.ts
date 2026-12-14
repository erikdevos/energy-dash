/*
 * Toets het model dag voor dag aan je gemeten verbruik (data/meterstanden.json + SolarEdge-opwek).
 * Het model wordt afgestemd op de laatste 12 maanden (zoals het dashboard doet) en dan, met het echte weer
 * van elk jaar, vergeleken met wat je werkelijk verbruikte: de laatste 12 maanden (in het model), 2025 en 2024 (erbuiten).
 * Gebruik: npm run toets
 */
import { readdirSync, readFileSync } from 'node:fs';
import { calibrationTargets, startFromNotas } from '../src/model/calibrate';
import { calendarFor } from '../src/model/calendar';
import { householdLoad } from '../src/model/simulate';
import type { Scenario, YearData } from '../src/model/types';
import { getMeterDays } from '../server/meterstanden.ts';
import { getWeatherOmYear, getWeatherRolling } from '../server/pvgis.ts';

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayDate = (year: number, idx: number) => iso(Date.UTC(year, 0, 1 + idx + (year % 4 === 0 && idx >= 59 ? 1 : 0)));
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

function pearson(x: number[], y: number[]) {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxy / Math.sqrt(sxx * syy);
}

interface Pair { date: string; model: number; meas: number; temp: number }

function report(label: string, pairs: Pair[]) {
  const meas = pairs.map((p) => p.meas), model = pairs.map((p) => p.model);
  const bias = mean(model) - mean(meas);
  const mae = mean(pairs.map((p) => Math.abs(p.model - p.meas)));
  // wat temperatuur alleen zou kunnen verklaren: lineaire fit op de stookgraaddagen, afgestemd op deze zelfde dagen
  const hdd = pairs.map((p) => Math.max(0, 17 - p.temp));
  const mh = mean(hdd), mm = mean(meas);
  const sl = hdd.reduce((a, h, i) => a + (h - mh) * (meas[i] - mm), 0) / hdd.reduce((a, h) => a + (h - mh) ** 2, 0);
  const ic = mm - sl * mh;
  const maeT = mean(pairs.map((p, i) => Math.abs(ic + sl * hdd[i] - p.meas)));
  console.log(`\n=== ${label} (${pairs.length} dagen) ===`);
  console.log(`gemeten ${mean(meas).toFixed(1)} kWh/dag, model ${mean(model).toFixed(1)} (bias ${bias >= 0 ? '+' : ''}${bias.toFixed(1)} = ${((bias / mean(meas)) * 100).toFixed(0)}%)`);
  console.log(`dagcorrelatie r = ${pearson(model, meas).toFixed(2)}, gemiddelde dagfout ${mae.toFixed(1)} kWh`);
  console.log(`ter vergelijking, alleen temperatuur (lijn per periode afgestemd): r = ${pearson(hdd, meas).toFixed(2)}, dagfout ${maeT.toFixed(1)} kWh (basis ${ic.toFixed(1)}, ${sl.toFixed(2)} per graaddag)`);
  const months = new Map<string, Pair[]>();
  for (const p of pairs) months.set(p.date.slice(0, 7), [...(months.get(p.date.slice(0, 7)) ?? []), p]);
  console.log('maand     dagen  gemeten  model  verschil');
  for (const [m, ps] of [...months].sort()) {
    const a = ps.reduce((s, p) => s + p.meas, 0), b = ps.reduce((s, p) => s + p.model, 0);
    console.log(`${m}  ${String(ps.length).padStart(4)}  ${a.toFixed(0).padStart(7)} ${b.toFixed(0).padStart(6)}  ${(((b - a) / a) * 100).toFixed(0).padStart(6)}%`);
  }
}

async function main() {
  const f = readdirSync('data/cache').find((n) => n.startsWith('weather-rolling-'));
  if (!f) throw new Error('geen weer van de laatste 12 maanden in data/cache: start eerst de server');
  const loc = read(`data/cache/${f}`);
  const q = { lat: loc.lat, lon: loc.lon, angle: loc.angle, orientation: loc.orientation };
  const meter = await getMeterDays();
  const measured = new Map(meter.days.filter((d) => d.verbruik !== undefined).map((d) => [d.d, d.verbruik as number]));
  console.log(`meterstanden: ${meter.from} t/m ${meter.through}, ${measured.size} dagen met verbruik (opwek + afname - teruglevering)`);

  // Afstemmen op de laatste 12 maanden, zoals het dashboard.
  const rolling = await getWeatherRolling(q);
  const prices = read('data/cache/prices-rolling.json');
  const rdata: YearData = { priceYear: 2026, epex: prices.prices, weatherYear: 2026, pvPerKwp: rolling.pvPerKwp, tempC: rolling.tempC };
  const set = read('data/jaarnotas.json');
  const maanden = read('data/maanden.json');
  const se = read('data/cache/solaredge.json');
  const pvBy = new Map<string, number>([...se.history.v, ...se.months.v].map((x: { m: string; kwh: number }) => [x.m, x.kwh]));
  const target = calibrationTargets(set, maanden, pvBy).find((t) => t.id === 'laatste-12');
  if (!target) throw new Error('doel laatste-12 niet gevonden');
  const s0 = startFromNotas(set, target, rdata);
  // de metingen horen bij de situatie zonder nieuwe kozijnen
  const s: Scenario = { ...s0, verbruik: { ...s0.verbruik, isolatieBesparing: 0 } };
  console.log(`afgestemd: basisOverdag ${s.verbruik.basisOverdag}, overig ${Math.round(s.verbruik.overigKwh ?? 0)} kWh, basis ${Math.round(s.verbruik.basisKwh)}, warmte ${Math.round(s.verbruik.verwarmingKwh)}, pvfactor ${s.zon.opbrengstFactor.toFixed(2)}`);

  const dailyModel = (data: YearData, year: number) => {
    const cal = calendarFor(year);
    const load = householdLoad(s, data, cal).load;
    const out = new Float64Array(365);
    for (let i = 0; i < 8760; i++) out[cal.day[i]] += load[i];
    const t = new Float64Array(365), n = new Float64Array(365);
    for (let i = 0; i < 8760; i++) { t[cal.day[i]] += data.tempC[i]; n[cal.day[i]]++; }
    return { out, temp: Array.from(t, (v, i) => v / n[i]) };
  };

  // 1. laatste 12 maanden (de dagen van 14 december 2025 t/m 12 december 2026)
  {
    const { out, temp } = dailyModel(rdata, 2026);
    const pairs: Pair[] = [];
    for (let idx = 0; idx < 365; idx++) {
      const date = dayDate(2026, idx);
      if (date === '2026-12-13') continue; // half echt, half vorig jaar
      const real = date > '2026-12-13' ? iso(Date.parse(date) - 365 * DAY) : date;
      const m = measured.get(real);
      if (m !== undefined) pairs.push({ date: real, model: out[idx], meas: m, temp: temp[idx] });
    }
    pairs.sort((a, b) => a.date.localeCompare(b.date));
    report('laatste 12 maanden (hierop is het model afgestemd)', pairs);
    const last30 = pairs.filter((p) => p.date >= '2026-11-13');
    console.log(`laatste 30 dagen: gemeten ${mean(last30.map((p) => p.meas)).toFixed(1)}, model ${mean(last30.map((p) => p.model)).toFixed(1)} kWh/dag`);
  }

  // 2. eerdere jaren, buiten de afstemming
  for (const year of [2025, 2024]) {
    const w = await getWeatherOmYear(q, year);
    const data: YearData = { priceYear: year, epex: new Array<number>(8760).fill(0), weatherYear: year, pvPerKwp: w.pvPerKwp, tempC: w.tempC };
    const { out, temp } = dailyModel(data, year);
    const pairs: Pair[] = [];
    for (let idx = 0; idx < 365; idx++) {
      const date = dayDate(year, idx);
      const m = measured.get(date);
      if (m !== undefined) pairs.push({ date, model: out[idx], meas: m, temp: temp[idx] });
    }
    report(`${year} (buiten de afstemming)`, pairs);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
