// Toetst de kosten per maand (src/model/maandkosten.ts) op je draaiende dashboard: kloppen de kWh per maand met de meterstanden,
// en wat als alleen het dagtotaal bekend was? Gebruik: npx tsx scripts/check-maandkosten.ts (met `npm run dev` ernaast).
import { BASE_SCENARIO, makePresets } from '../src/model/defaults';
import { maandKosten, windowStart } from '../src/model/maandkosten';
import type { HistoryResponse, HourlyWeather, JaarnotaSet, MeterDagen, SolarDaysData, SolarQuartersData } from '../src/lib/api';

const get = async <T>(path: string) => (await (await fetch(`http://localhost:${process.env.API_PORT ?? 5174}${path}`)).json()) as T;
const DAY = 86_400_000;
const through = new Date(Date.now() - DAY).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const start = windowStart(through, 12);
const from = Date.parse(start) - DAY;
const [meter, history, solar, solarQuarters, weather, prices, nota] = await Promise.all([
  get<MeterDagen>('/api/meterstanden'),
  get<HistoryResponse>(`/api/history?days=${Math.ceil((Date.now() - from) / DAY)}&res=60`),
  get<SolarDaysData>('/api/solar/days'),
  get<SolarQuartersData>('/api/solar/kwartieren'),
  get<HourlyWeather>(`/api/weather?from=${from}`),
  get<{ prices: Array<[number, number]> }>(`/api/prices/uren?from=${from}`),
  get<JaarnotaSet>('/api/jaarnotas'),
]);
const base = { ...BASE_SCENARIO, belasting: { ...BASE_SCENARIO.belasting, dalVanafUur: nota.dalVanafUur ?? 23 } };
const contract = makePresets(base.contract).find((p) => p.id === 'dyn2027')!.apply(base);
const input = { meter, hours: history.buckets, solar: solar.days, solarQuarters, weather, prices: prices.prices, contract, through, months: 12 };
const rows = maandKosten(input);
const n = (v: number, w = 7, d = 0) => v.toFixed(d).padStart(w);
let fout = 0;
console.log(`venster ${start} t/m ${through}\nmaand    dgn   afname   meter    terug   meter  kosten  uur gemeten`);
for (const m of rows) {
  const days = meter.days.filter((d) => d.d.startsWith(m.key) && d.d >= start && d.d <= through);
  const imp = days.reduce((a, d) => a + d.afnameNormaal + d.afnameDal, 0);
  const exp = days.reduce((a, d) => a + d.terugNormaal + d.terugDal, 0);
  // meterstanden zijn hele kWh, dus een halve kWh per dag speling; een maand die deels uit P1 komt vergelijken we niet
  const vol = days.length === m.days;
  const ok = !vol || (Math.abs(imp - m.imp) <= m.days / 2 && Math.abs(exp - m.exp) <= m.days / 2);
  if (!ok) fout++;
  console.log(`${m.key} ${n(m.days, 4)} ${n(m.imp, 8)} ${vol ? n(imp) : '      -'} ${n(m.exp, 8)} ${vol ? n(exp) : '      -'} ${n(m.totaal)} ${n(m.gemeten * 100, 6)}% ${ok ? '' : ' WIJKT AF'}`);
}
const sum = (r: typeof rows) => r.reduce((a, m) => a + m.totaal, 0);
// uren verbergen, dagtotalen houden: hoeveel scheelt de verdeling over de uren in de maanden waar we die kennen?
const blind = maandKosten({ ...input, hours: input.hours.map((b) => ({ ...b, gap: true })) });
console.log(`samen € ${sum(rows).toFixed(0)}; alles geschat per uur (vlak verloop): € ${sum(blind).toFixed(0)}`);
for (const m of rows) if (m.gemeten > 0.3) console.log(`  ${m.key}: met gemeten uren € ${m.totaal.toFixed(0)}, zonder € ${blind.find((b) => b.key === m.key)!.totaal.toFixed(0)}`);
if (fout) process.exit(1);
