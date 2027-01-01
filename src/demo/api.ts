import type {
  DryerData,
  Aanbieding,
  AdaxData,
  AdaxMinutesData,
  AdaxQuartersData,
  Api,
  ApparatenData,
  DagMeting,
  HistoryBucket,
  HourlyWeather,
  Jaarnota,
  JaarnotaSet,
  MaandData,
  MeterCheckData,
  MeterDagen,
  MeterstandData,
  PriceYear,
  SolarData,
  SolarDaysData,
  SolarQuartersData,
  WeatherYear,
} from '../lib/api';
import type { Appliance } from '../model/appliances';
import type { SupplierData } from '../model/suppliers';
import leveranciers from '../../data/leveranciers.json';
import apparatenVoorbeeld from '../../data/apparaten.mock.json';
import { HOURS, ghiAt, hourIndex, makePrices, makeSky, pvPerKwp, type Sky } from './climate';
import { HOUSE, WORLD_YEAR, add, dayTotals, emptyTotals, getWorld, months, quarter, startTs, tempAt } from './household';
import { DAY, HOUR, QUARTER, addDays, dayKey, dayStart, hash01, local, pad } from './util';

/*
 * De demo-versie van `api`: dezelfde functies als in lib/api.ts, maar de antwoorden komen uit een verzonnen huishouden
 * (zie household.ts) in plaats van uit de server. Er wordt niets opgehaald en niets bewaard, behalve de apparatenlijst
 * die je zelf aanpast (in je eigen browser). Alleen het leveranciersbestand en het voorbeeld van de apparaten komen uit de
 * repo; dat zijn openbare marktgegevens en een voorbeeldlijst.
 */

const SOURCE = 'Verzonnen demodata (geen echte metingen of marktprijzen)';
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const iso = (ts: number) => new Date(ts).toISOString();
const tick = <T>(v: T): Promise<T> => Promise.resolve(v);

// ---------- weer en prijzen ----------

const skies = new Map<number, Sky>();
function skyFor(year: number): Sky {
  if (year === WORLD_YEAR) return getWorld().sky;
  let s = skies.get(year);
  if (!s) {
    s = makeSky(year * 31 + 7);
    skies.set(year, s);
  }
  return s;
}

const priceCache = new Map<number, number[]>();
function pricesFor(year: number): number[] {
  if (year === WORLD_YEAR) return getWorld().prices;
  let p = priceCache.get(year);
  if (!p) {
    p = makePrices(year, skyFor(year));
    priceCache.set(year, p);
  }
  return p;
}

const rolling = () => ({ window: { from: iso(Date.now() - 365 * DAY), till: iso(Date.now()) } });

// ---------- jaarnota's, maanden, dagen ----------

const TARIEVEN = {
  2024: { norm: 0.16213, terug: 0.14, tlk: 0.1, vast: 0.2, net: 1.0121, verm: -1.4363, eb: 0.1088 },
  2025: { norm: 0.14835, terug: 0.15, tlk: 0.115, vast: 0.21153, net: 1.0645, verm: -1.43822, eb: 0.10154 },
} as const;
const BTW = 1.21;

function yearTotals(year: number) {
  return months()
    .filter((x) => x.y === year)
    .reduce((a, x) => ({ imp: a.imp + x.imp, impD: a.impD + x.impD, exp: a.exp + x.exp, expD: a.expD + x.expD }), { imp: 0, impD: 0, exp: 0, expD: 0 });
}

/** Verzonnen eindstand op de nota van 2025; de stand op 1 januari 2027 telt daar het jaar 2026 bij op. */
const EINDSTAND_2025 = { leveringNormaal: 11200, leveringDal: 10900, terugleveringNormaal: 9800, terugleveringDal: 4700 };

function meterstand(t: string): MeterstandData {
  if (local(Date.parse(t)).y !== 2027 || Date.parse(t) !== dayStart(Date.UTC(2027, 0, 1, 12))) return { stand: null };
  const x = yearTotals(2026);
  const e = EINDSTAND_2025;
  return {
    stand: {
      t,
      meter: {
        importT1: r3(e.leveringDal + x.impD),
        importT2: r3(e.leveringNormaal + x.imp - x.impD),
        exportT1: r3(e.terugleveringDal + x.expD),
        exportT2: r3(e.terugleveringNormaal + x.exp - x.expD),
      },
      geschat: false,
    },
  };
}

function nota(year: 2024 | 2025): Jaarnota {
  const t = TARIEVEN[year];
  const tot = yearTotals(year);
  const dagen = year % 4 === 0 ? 366 : 365;
  const netto = tot.imp - tot.exp; // positief: meer afgenomen dan teruggeleverd
  const stroom = netto > 0 ? netto * t.norm * BTW : netto * t.terug;
  const bedragen = {
    stroomNaSaldering: r2(stroom),
    energiebelasting: r2(netto > 0 ? netto * t.eb * BTW : 0),
    terugleverkosten: r2(tot.exp * t.tlk),
    vasteLeveringskosten: r2(t.vast * BTW * dagen),
    netbeheer: r2(t.net * BTW * dagen),
    vermindering: r2(t.verm * BTW * dagen),
    totaal: 0,
  };
  bedragen.totaal = r2(Object.values(bedragen).reduce((a, b) => a + b, 0));
  return {
    label: String(year),
    notanummer: `DEMO-${year}`,
    notadatum: `${year + 1}-01-15`,
    bron: 'Verzonnen voorbeeld',
    periode: { van: `${year}-01-01`, tot: `${year + 1}-01-01` },
    levering: { normaal: Math.round(tot.imp - tot.impD), dal: Math.round(tot.impD) },
    teruglevering: { normaal: Math.round(tot.exp - tot.expD), dal: Math.round(tot.expD) },
    nettoTeruglevering: Math.round(-netto),
    ...(year === 2025 ? { meterstandenEind: EINDSTAND_2025 } : {}),
    tarieven: {
      leveringNormaalExcl: t.norm,
      leveringDalExcl: t.norm,
      terugleververgoeding: t.terug,
      terugleverkostenPerKwh: t.tlk,
      vasteLeveringskostenPerDagExcl: t.vast,
      netbeheerPerDagExcl: t.net,
      verminderingPerDagExcl: t.verm,
    },
    bedragen,
  };
}

function jaarnotas(): JaarnotaSet {
  const notas = [nota(2024), nota(2025)];
  const termijn = Math.round(notas[1].bedragen.totaal / 12);
  const nu = local(Date.now());
  const termijnen: NonNullable<JaarnotaSet['termijnen']> = [];
  for (let mo = 0; mo < 12 && (nu.y > 2026 || mo <= nu.m); mo++) termijnen.push({ maand: `2026-${pad(mo + 1)}`, bedrag: termijn });
  return {
    mock: false,
    leverancier: 'Greenchoice',
    product: 'Groen&Vrij Wind en Zon, 1 jaar vast',
    netbeheerder: 'Liander',
    aansluiting: '3x25A',
    dalVanafUur: 23,
    locatie: { plaats: HOUSE.plaats, lat: HOUSE.lat, lon: HOUSE.lon },
    installatie: {
      hoofdaansluiting: '3x25A',
      dak: 'Schuin dak op het zuiden',
      panelen: HOUSE.panelen,
      wpPerPaneel: HOUSE.wpPerPaneel,
      orientatie: HOUSE.orientatie,
      hellingshoek: HOUSE.hellingshoek,
    },
    contract: { type: 'vast', einddatum: '2027-01-01', termijnbedrag: termijn },
    opmerkingen: ['Demo: alle cijfers zijn verzonnen. Een eigen dashboard leest hier je echte jaarnota\'s.'],
    notas,
    termijnen,
  };
}

function maanden(): MaandData {
  return {
    bron: SOURCE,
    maanden: months().map((m) => ({ maand: m.m, afname: Math.round(m.imp), teruglevering: Math.round(m.exp), ...(m.partial ? { deel: true } : {}) })),
  };
}

/** Verzonnen droogbeurten van de laatste 70 dagen, met af en toe een beurt die de meting niet zag. */
function droger(): DryerData {
  const now = Date.now();
  const today = dayStart(now);
  const cycles: DryerData['cycles'] = [];
  const unseen: DryerData['unseen'] = [];
  const programs = ['MIXDRY', 'COTTON_ECO', 'SYNTHETICS', 'TOWELS'];
  for (let d = addDays(today, -70); d <= today; d = addDays(d, 1)) {
    const n = hash01(d / DAY, 51) < 0.35 ? 0 : hash01(d / DAY, 52) < 0.78 ? 1 : 2;
    for (let i = 0; i < n; i++) {
      const start = d + (8 + hash01(d / DAY, 60 + i) * 11) * HOUR;
      const dur = (80 + hash01(d / DAY, 70 + i) * 90) * 60_000;
      if (start + dur > now - 20 * 60_000) continue;
      if (hash01(d / DAY, 80 + i) < 0.08) {
        unseen.push({ t: start + dur + 5 * 60_000, n: 1 });
        continue;
      }
      const avg = 500 + hash01(d / DAY, 90 + i) * 700;
      cycles.push({
        start,
        end: start + dur,
        program: programs[Math.floor(hash01(d / DAY, 100 + i) * programs.length)],
        fase: 2,
        avgW: Math.round(avg),
        kwh: Math.round(((avg * dur) / HOUR / 1000) * 100) / 100,
        q: hash01(d / DAY, 110 + i) < 0.7 ? 'goed' : 'ruw',
      });
    }
  }
  return {
    configured: true,
    now: { t: now, stale: false, connected: true, state: 'IDLE', phase: 'UNAVAILABLE', door: 'CLOSED', program: 'MY_DRY_PR_MIXDRY', running: false, remainingMin: null, since: null },
    live: null,
    model: 'Demo-droger',
    pnc: null,
    lifetime: 120 + cycles.length + unseen.length,
    since: addDays(today, -70),
    error: null,
    cycles,
    unseen,
  };
}

function meterDagen(): MeterDagen {
  const days: MeterDagen['days'] = [];
  const today = dayStart(Date.now());
  for (let d = startTs(); d < today; d = addDays(d, 1)) {
    const t = dayTotals(d);
    days.push({
      d: dayKey(d),
      afnameNormaal: Math.round(t.imp - t.impD),
      afnameDal: Math.round(t.impD),
      terugNormaal: Math.round(t.exp - t.expD),
      terugDal: Math.round(t.expD),
      pv: r1(t.pv),
      verbruik: r1(t.pv + t.imp - t.exp),
    });
  }
  return { from: days[0]?.d ?? '', through: days.at(-1)?.d ?? '', days };
}

function dagen(): { dagen: DagMeting[] } {
  const out: DagMeting[] = [];
  const today = dayStart(Date.now());
  for (let d = addDays(today, -60); d < today; d = addDays(d, 1)) {
    const t = dayTotals(d);
    out.push({
      datum: dayKey(d),
      afnameNormaal: Math.round(t.imp - t.impD),
      afnameDal: Math.round(t.impD),
      terugNormaal: Math.round(t.exp - t.expD),
      terugDal: Math.round(t.expD),
    });
  }
  return { dagen: out };
}

// ---------- meter ----------

/** Meterstand (kWh): een ruw lineair verloop vanaf de start, genoeg voor de weergave in mock-modus. */
function meterAt(ts: number) {
  const days = Math.max(0, (ts - startTs()) / DAY);
  return {
    importT1: r3(5200 + days * 6.9), // dal
    importT2: r3(6100 + days * 6.2), // normaal
    exportT1: r3(3300 + days * 4.1),
    exportT2: r3(7400 + days * 7.6),
  };
}

function history(days: number, res: number) {
  const now = Date.now();
  const buckets: HistoryBucket[] = [];
  const first = startTs();
  const step = res * 60_000;
  const fillFrom = addDays(dayStart(now), -6) + 14 * HOUR; // zelfde begin als de tweede meter (meterControle)
  const next = (t: number) => (res >= 1440 ? addDays(t, 1) : t + step);
  let t = res >= 1440 ? dayStart(now - days * DAY) : Math.floor((now - days * DAY) / step) * step;
  if (t < first) t = res >= 1440 ? first : Math.ceil(first / step) * step;
  for (; t < now; t = next(t)) {
    const tot = emptyTotals();
    let pI = 0;
    let pE = 0;
    for (let q = Math.ceil(t / QUARTER); q * QUARTER < next(t) && q * QUARTER < now; q++) {
      const x = quarter(q);
      add(tot, x);
      pI = Math.max(pI, x.pImp);
      pE = Math.max(pE, x.pExp);
    }
    buckets.push({ t: iso(t), imp: r3(tot.imp), exp: r3(tot.exp), impD: r3(tot.impD), expD: r3(tot.expD), pImpMax: pI, pExpMax: pE });
    const hour = Math.floor(t / HOUR) * HOUR;
    if (res < 1440 && hour >= fillFrom && hour + HOUR + QUARTER < now && sparkyMissed(hour)) buckets[buckets.length - 1].fill = true;
  }
  return { mode: 'mock' as const, res, buckets, first: iso(first), records: Math.floor((now - first) / QUARTER) };
}

// ---------- zonnepanelen ----------

function solar(): SolarData {
  const now = Date.now();
  const cur = quarter(Math.floor(now / QUARTER));
  const today = dayStart(now);
  const days: NonNullable<SolarData['days']> = [];
  for (let d = Math.max(startTs(), addDays(today, -430)); d < today; d = addDays(d, 1)) days.push({ d: dayKey(d), kwh: r2(dayTotals(d).pv) });
  const done = Math.floor(now / QUARTER) * QUARTER - QUARTER;
  const l = local(done);
  return {
    configured: true,
    fetchedAt: iso(now),
    lastUpdate: `${l.y}-${pad(l.m + 1)}-${pad(l.d)} ${pad(l.h)}:${pad(l.min)}:00`,
    nowW: Math.round(cur.pvW),
    dayKwh: r2(dayTotals(today, now).pv),
    days,
    months: months(now).map((m) => ({ m: m.m, kwh: r1(m.pv) })),
  };
}

/** Alle dagopbrengsten sinds de start, tot en met gisteren (de lopende dag is nog niet af). */
function solarDays(): SolarDaysData {
  const today = dayStart(Date.now());
  const days: SolarDaysData['days'] = [];
  for (let d = startTs(); d < today; d = addDays(d, 1)) days.push({ d: dayKey(d), kwh: r2(dayTotals(d).pv) });
  return { complete: true, through: days.length ? days[days.length - 1].d : '', days };
}

/** Gemiddeld vermogen (W) per kwartier voor de laatste vier weken, tot en met gisteren. */
function solarQuarters(): SolarQuartersData {
  const today = dayStart(Date.now());
  const days: Record<string, number[]> = {};
  for (let d = Math.max(startTs(), addDays(today, -28)); d < today; d = addDays(d, 1)) {
    days[dayKey(d)] = Array.from({ length: 96 }, (_, s) => Math.round(quarter(Math.round(d / QUARTER) + s).pvW));
  }
  const keys = Object.keys(days);
  return { through: keys.length ? keys[keys.length - 1] : '', days };
}

// ---------- Adax: elektrische radiatoren per ruimte ----------

const KAMERS = [
  { id: 'woonkamer', naam: 'Woonkamer', aandeel: 0.3 },
  { id: 'slaapkamer', naam: 'Slaapkamer', aandeel: 0.14 },
  { id: 'kinderkamer', naam: 'Kinderkamer', aandeel: 0.11 },
  { id: 'werkkamer', naam: 'Werkkamer', aandeel: 0.13 },
];

function adax(): AdaxData {
  const now = Date.now();
  const today = dayStart(now);
  const dayStarts: number[] = [];
  for (let d = addDays(today, -60); d <= today; d = addDays(d, 1)) dayStarts.push(d + 4 * HOUR);
  const rooms = KAMERS.map((k) => ({
    id: k.id,
    naam: k.naam,
    uren: dayStarts
      .filter((t) => t < now)
      .map((t): [number, number] => {
        let wh = 0;
        for (let q = t / QUARTER; q * QUARTER < t + DAY && q * QUARTER < now; q++) wh += quarter(q).heatW * 0.25 * k.aandeel;
        return [t, Math.round(wh * (0.9 + 0.2 * hash01(t / HOUR, k.naam.length)))];
      }),
  }));
  const endHour = Math.floor(now / HOUR) * HOUR;
  const uur = KAMERS.map((k) => ({
    id: k.id,
    naam: k.naam,
    punten: Array.from({ length: 72 }, (_, i): [number, number] => {
      const h = endHour - (71 - i) * HOUR;
      let wh = 0;
      for (let q = h / QUARTER; q * QUARTER < h + HOUR && q * QUARTER < now; q++) wh += quarter(q).heatW * 0.25 * k.aandeel;
      return [h, Math.round(wh)];
    }),
  }));
  return { configured: true, lastSync: iso(now), error: null, rooms, uur };
}

/** Kwartierdata van de verzonnen radiatoren: de laatste 28 dagen, met een paar gaten zoals in het echt. */
function adaxQuarters(): AdaxQuartersData {
  const now = Date.now();
  const lastQ = Math.floor(now / QUARTER);
  const n = 28 * 96;
  const firstQ = lastQ - n + 1;
  const rooms = KAMERS.map((k, ki) => {
    const wh: Array<number | null> = [];
    const st: string[] = [];
    const est: Array<number | null> = [];
    const es: string[] = [];
    const temp: Array<number | null> = [];
    const doel: Array<number | null> = [];
    for (let i = 0; i < n; i++) {
      const q = firstQ + i;
      const t = q * QUARTER;
      const hole = hash01(Math.floor(q / 12), ki + 3) < 0.08 || q === lastQ;
      const heat = quarter(q).heatW * 0.25 * k.aandeel * (0.85 + 0.3 * hash01(q, ki));
      const hour = new Date(t).getUTCHours();
      const target = hour >= 7 && hour < 22 ? 20 : 16;
      if (hole) {
        wh.push(null);
        st.push('-');
        // de gaten krijgen een schatting, behalve het lopende kwartier
        est.push(q === lastQ ? null : Math.round(heat * (0.9 + 0.2 * hash01(q, 120 + ki))));
        es.push(q === lastQ ? '-' : 'd');
        temp.push(null);
        doel.push(null);
      } else {
        est.push(null);
        es.push('-');
        wh.push(Math.round(heat));
        st.push(hash01(q, 90 + ki) < 0.1 ? 'g' : 'm');
        temp.push(r1(target - 0.6 + 1.2 * hash01(q, 40 + ki)));
        doel.push(target);
      }
    }
    return { id: k.id, naam: k.naam, wh, st: st.join(''), est, es: es.join(''), temp, doel };
  });
  return { configured: true, from: firstQ * QUARTER, n, lastSample: now - 4 * 60_000, rooms };
}

/** Minuutverloop van de verzonnen radiatoren: de energie van elk kwartier als pulsen van een radiator van 1 kW. */
function adaxMinutes(dayKey: string): AdaxMinutesData {
  const [y, mo, d] = dayKey.split('-').map(Number);
  const start = dayStart(Date.UTC(y, mo - 1, d, 12));
  const end = dayStart(start + 26 * HOUR);
  const n = Math.round((end - start) / 60_000);
  const now = Date.now();
  const RATED = 1000;
  const rooms = KAMERS.map((k, ki) => {
    const w: Array<number | null> = new Array(n).fill(null);
    const src: string[] = new Array(n).fill('-');
    for (let qm = 0; qm < n; qm += 15) {
      const q = Math.floor((start + qm * 60_000) / QUARTER);
      if (q * QUARTER >= now) continue;
      const hole = hash01(Math.floor(q / 12), ki + 3) < 0.08;
      const wh = quarter(q).heatW * 0.25 * k.aandeel * (0.85 + 0.3 * hash01(q, ki));
      if (hole) {
        // zonder meting: een schatting, gelijkmatig over het kwartier
        for (let j = 0; j < Math.min(15, n - qm); j++) {
          w[qm + j] = Math.round(wh * 4);
          src[qm + j] = 'e';
        }
        continue;
      }
      const on = Math.min(15, Math.round((wh / RATED) * 60));
      const phase = Math.floor(hash01(q, 70 + ki) * 15);
      for (let j = 0; j < Math.min(15, n - qm); j++) {
        // de eerste kamer volgt de P1-pulsen (f), de andere worden gelijkmatig verdeeld (a)
        const isOn = ((j + phase) % 15) < on;
        w[qm + j] = ki === 0 ? (isOn ? RATED : 0) : Math.round(wh * 4);
        src[qm + j] = ki === 0 ? 'f' : 'a';
      }
    }
    return { id: k.id, naam: k.naam, fase: ki === 0 ? 1 : 3, r: ki === 0 ? 0.78 : 0.35, timing: ki === 0, w, src: src.join('') };
  });
  return { d: dayKey, from: start, n, rooms };
}

// ---------- tweede P1-meter ----------

/** De verzonnen Zonneplan-meter: dezelfde uren met een klein afrondingsverschil, en 's nachts af en toe een uur dat de Sparky mist. */
/** Uren waarin de eerste meter zogenaamd niet werd uitgelezen: een deel van de nacht. */
const sparkyMissed = (hour: number) => local(hour).h < 6 && hash01(hour / HOUR, 133) < 0.35;

function meterControle(): MeterCheckData {
  const now = Date.now();
  const end = Math.floor((now - 15 * 60_000) / HOUR) * HOUR;
  const since = addDays(dayStart(now), -6) + 14 * HOUR;
  const hours: MeterCheckData['hours'] = [];
  const days = new Map<string, MeterCheckData['days'][number]>();
  for (let t = since; t < end; t += HOUR) {
    const tot = emptyTotals();
    for (let q = t / QUARTER; q * QUARTER < t + HOUR; q++) add(tot, quarter(q));
    const zImp = r3(tot.imp);
    const zExp = r3(tot.exp);
    const sImp = r3(Math.max(0, tot.imp + (hash01(t / HOUR, 131) - 0.5) * 0.006));
    const sExp = tot.exp > 0.01 ? r3(tot.exp + (hash01(t / HOUR, 132) - 0.5) * 0.006) : r3(tot.exp);
    const missed = sparkyMissed(t);
    hours.push({ t, zImp, zExp, sImp: missed ? null : sImp, sExp: missed ? null : sExp });
    const d = days.get(dayKey(t)) ?? { d: dayKey(t), hours: 0, sImp: 0, sExp: 0, zImp: 0, zExp: 0 };
    days.set(d.d, { d: d.d, hours: d.hours + 1, sImp: r3(d.sImp + sImp), sExp: r3(d.sExp + sExp), zImp: r3(d.zImp + zImp), zExp: r3(d.zExp + zExp) });
  }
  return { configured: true, error: null, lastFetch: now - 4 * 60_000, since, days: [...days.values()], hours };
}

// ---------- prijzen van vandaag, aanbieding, apparaten ----------

function pricesToday() {
  const now = Date.now();
  const start = dayStart(now);
  const hours = local(now).h >= 13 ? 48 : 24; // morgen komt pas na ongeveer 13 uur
  const prices = pricesFor(WORLD_YEAR);
  const out: Array<{ t: string; price: number }> = [];
  for (let i = 0; i < hours; i++) {
    const t = start + i * HOUR;
    out.push({ t: iso(t), price: prices[Math.min(HOURS - 1, hourIndex(t))] });
  }
  return { prices: out };
}

/** Een verzonnen persoonlijk aanbod, zodat de kaart "Jouw aanbod" ook in de demo te zien is. */
function aanbiedingen(): { aanbiedingen: Aanbieding[] } {
  const regels = {
    verbruik: 484.4,
    energiebelasting: 500.6,
    inkoopvergoeding: 94,
    vasteKosten: 75,
    netbeheer: 478,
    verminderingEB: -628.7,
    terugleververgoeding: -273,
    ebTeruggave: 0,
    zonnebonus: -27.3,
  };
  const jaarkosten = r1(Object.values(regels).reduce((a, b) => a + b, 0));
  return {
    aanbiedingen: [
      {
        id: 'demo-zonneplan',
        leverancier: 'Zonneplan',
        contractId: 'zonneplan',
        datum: '2026-12-01',
        bron: 'Verzonnen voorbeeldaanbod',
        afnameKwh: 4700,
        terugKwh: 4200,
        regels,
        jaarkosten,
        perMaand: r2(jaarkosten / 12),
        voorwaarden: ['Verzonnen voorbeeld: dit aanbod bestaat niet.', 'Dynamisch contract, zonder terugleverkosten.'],
        opmerking: 'Zo ziet een persoonlijk aanbod eruit naast wat het model uitrekent.',
      },
    ],
  };
}

const APPARATEN_KEY = 'energy-dash:demo:apparaten';
function readApparaten(): ApparatenData {
  try {
    const raw = localStorage.getItem(APPARATEN_KEY);
    if (raw) return { bron: 'eigen', apparaten: JSON.parse(raw) as Appliance[] };
  } catch {
    /* opslag niet beschikbaar of kapot: dan het voorbeeld */
  }
  return { bron: 'voorbeeld', apparaten: (apparatenVoorbeeld as { apparaten: Appliance[] }).apparaten };
}

// ---------- de api ----------

export const demoApi: Api = {
  prices: (year) => {
    const prices = pricesFor(year);
    const p: PriceYear = { year, source: SOURCE, prices, ...(year === WORLD_YEAR ? rolling() : {}) };
    return tick(p);
  },
  weather: (loc, year) => {
    const sky = skyFor(year);
    const pv = pvPerKwp(sky, loc.lat, loc.lon, loc.angle, loc.orientation);
    const w: WeatherYear = {
      year,
      source: SOURCE,
      lat: loc.lat,
      lon: loc.lon,
      orientation: loc.orientation,
      pvPerKwp: Array.from(pv),
      tempC: Array.from(sky.tempC, (t) => r1(t)),
      ...(year === WORLD_YEAR ? rolling() : {}),
    };
    return tick(w);
  },
  live: () => {
    const now = Date.now();
    const q = quarter(Math.floor(now / QUARTER));
    const wobble = (hash01(Math.floor(now / 5000), 9) - 0.5) * 260;
    const net = Math.round((q.imp - q.exp) * 4000 + wobble);
    const today = dayTotals(dayStart(now), now);
    return tick({
      ts: iso(now),
      mode: 'mock' as const,
      device: 'Demo-meter (verzonnen data)',
      importW: Math.max(0, net),
      exportW: Math.max(0, -net),
      phases: [0.42, 0.31, 0.27].map((f, k) => {
        const w = Math.round(q.loadW * f - q.pvW / 3 + wobble / 3);
        return { phase: `L${k + 1}`, importW: Math.max(0, w), exportW: Math.max(0, -w), voltage: 229 + k, currentA: Math.round((Math.abs(w) / 230) * 10) / 10 };
      }),
      meter: meterAt(now),
      today: { imp: r3(today.imp), exp: r3(today.exp) },
    });
  },
  solar: () => tick(solar()),
  solarDays: () => tick(solarDays()),
  solarQuarters: () => tick(solarQuarters()),
  solarConnect: () => Promise.resolve(),
  meterstand: (t) => tick(meterstand(t)),
  history: (days, res) => tick(history(days, res)),
  jaarnotas: () => tick(jaarnotas()),
  maanden: () => tick(maanden()),
  leveranciers: () => tick(leveranciers as unknown as SupplierData),
  weatherHourly: (from) => {
    const sky = getWorld().sky;
    const t: number[] = [];
    const tempC: number[] = [];
    const rad: number[] = [];
    const end = Math.floor(Date.now() / HOUR) * HOUR;
    for (let h = Math.floor(from / HOUR) * HOUR; h <= end; h += HOUR) {
      t.push(h);
      tempC.push(r1(tempAt(h)));
      rad.push(Math.round(ghiAt(sky, hourIndex(h))));
    }
    return tick<HourlyWeather>({ t, tempC, rad });
  },
  dagen: () => tick(dagen()),
  meterDagen: () => tick(meterDagen()),
  aanbiedingen: () => tick(aanbiedingen()),
  apparaten: () => tick(readApparaten()),
  saveApparaten: (apparaten) => {
    try {
      localStorage.setItem(APPARATEN_KEY, JSON.stringify(apparaten));
    } catch {
      /* opslag niet beschikbaar: de lijst blijft dan alleen deze sessie staan */
    }
    return tick<ApparatenData>({ bron: 'eigen', apparaten });
  },
  adax: () => tick(adax()),
  droger: () => tick(droger()),
  // niet gekoppeld: de pagina rekent het voorbeeld zelf uit (battery.ts)
  batterij: () => tick({ configured: false, error: null, since: null, now: null, quarters: { from: 0, soc: [], w: [], price: [] }, days: [], meting: null }),
  meterControle: () => tick(meterControle()),
  adaxQuarters: () => tick(adaxQuarters()),
  adaxMinutes: (d) => tick(adaxMinutes(d)),
  priceHours: (from) => {
    const prices = pricesFor(WORLD_YEAR);
    const out: Array<[number, number]> = [];
    for (let t = Math.ceil(from / HOUR) * HOUR; t <= Date.now(); t += HOUR) out.push([t, prices[Math.min(HOURS - 1, hourIndex(t))]]);
    return tick({ prices: out });
  },
  pricesToday: () => tick(pricesToday()),
};
