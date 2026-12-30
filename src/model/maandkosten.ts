import { bucketCost } from '../lib/usageCost';
import type { HistoryBucket, HourlyWeather, MeterDagen, SolarQuartersData } from '../lib/api';
import type { Scenario } from './types';

/*
 * Wat elke maand kost onder een contract zonder saldering, op je eigen metingen en de echte beursprijs van elk uur.
 *
 * De hoeveelheid per dag is altijd gemeten: de meterstanden van de leverancier, en voor de dagen daarna de P1-meter. Het uur waarin
 * die stroom viel kennen we alleen waar de P1-meter liep. Voor de andere uren verdelen we wat er van die dag overblijft, apart voor
 * normaal en dal, naar het verwachte verloop: je gemiddelde verbruik per uur van de dag (gemeten) min de opwek van die dag, die de
 * zonnestraling per uur volgt. Dat gemiddelde komt uit de maanden waarin de P1-meter liep, dus het past minder goed bij andere seizoenen.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' });

/** Lokale dag (jjjj-mm-dd) en uur van een tijdstip. */
function localHour(t: number): { d: string; h: number } {
  const s = stamp.format(t); // "2026-12-30 13"
  return { d: s.slice(0, 10), h: Number(s.slice(11, 13)) };
}

export interface MaandInput {
  meter: MeterDagen;
  /** P1 per uur; vakken met `gap` tellen niet als gemeten uur, wel voor het dagtotaal */
  hours: HistoryBucket[];
  /** opwek per dag (kWh) */
  solar: Array<{ d: string; kwh: number }>;
  solarQuarters: SolarQuartersData;
  weather: HourlyWeather;
  /** beursprijs per uur (begin in ms, € per kWh excl. btw) */
  prices: Array<[number, number]>;
  contract: Scenario;
  /** laatste dag die meetelt (jjjj-mm-dd), en het aantal kalendermaanden tot en met die dag */
  through: string;
  months: number;
}

export interface MaandKosten {
  /** jjjj-mm */
  key: string;
  /** dagen met gegevens, en het aantal dagen van de maand */
  days: number;
  dim: number;
  imp: number;
  exp: number;
  /** wat de afname kost, wat de teruglevering oplevert en de vaste kosten na aftrek van de vermindering (€) */
  afname: number;
  terug: number;
  vast: number;
  totaal: number;
  /** deel van de kWh waarvan ook het uur gemeten is (0-1) */
  gemeten: number;
}

interface DayTotal {
  impN: number;
  impD: number;
  expN: number;
  expD: number;
}


/** Eerste dag van het venster: de eerste van de maand, `months` kalendermaanden tot en met die van `through`. */
export function windowStart(through: string, months: number): string {
  return new Date(Date.UTC(Number(through.slice(0, 4)), Number(through.slice(5, 7)) - months, 1)).toISOString().slice(0, 10);
}

export function maandKosten(x: MaandInput): MaandKosten[] {
  const from = windowStart(x.through, x.months);
  // alle uren van het venster per lokale dag
  const slots = new Map<string, Array<{ t: number; h: number }>>();
  for (let t = Date.parse(from) - 3 * HOUR; t < Date.parse(x.through) + DAY + 3 * HOUR; t += HOUR) {
    const { d, h } = localHour(t);
    if (d < from || d > x.through) continue;
    (slots.get(d) ?? slots.set(d, []).get(d)!).push({ t, h });
  }
  const bucket = new Map(x.hours.map((b) => [Date.parse(b.t), b]));
  const spot = new Map(x.prices);
  const pvDay = new Map(x.solar.map((s) => [s.d, s.kwh]));
  const rad = new Map(x.weather.t.map((t, i) => [t, Math.max(0, x.weather.rad[i] || 0)]));
  const meterDay = new Map(x.meter.days.map((d): [string, DayTotal] => [d.d, { impN: d.afnameNormaal, impD: d.afnameDal, expN: d.terugNormaal, expD: d.terugDal }]));

  /** opwek per uur: gemeten per kwartier als we die hebben, anders het dagtotaal verdeeld naar de zonnestraling */
  const pvHours = (d: string, day: Array<{ t: number; h: number }>): number[] => {
    const q = x.solarQuarters.days[d];
    if (q) return day.map(({ h }) => q.slice(h * 4, h * 4 + 4).reduce((a, w) => a + (w || 0) / 4000, 0));
    const w = day.map(({ t }) => rad.get(t) ?? 0);
    const sum = w.reduce((a, b) => a + b, 0);
    return w.map((v) => (sum > 0 ? ((pvDay.get(d) ?? 0) * v) / sum : 0));
  };

  // gemiddeld verbruik per uur van de dag, uit de uren waarvan zowel de meter als de opwek gemeten is
  const loadSum = new Array<number>(24).fill(0);
  const loadN = new Array<number>(24).fill(0);
  for (const [d, day] of slots) {
    if (!x.solarQuarters.days[d]) continue;
    const pv = pvHours(d, day);
    day.forEach(({ t, h }, i) => {
      const b = bucket.get(t);
      if (!b || b.gap) return;
      loadSum[h] += Math.max(0, b.imp - b.exp + pv[i]);
      loadN[h]++;
    });
  }
  const enough = loadN.every((n) => n >= 3);
  const shape = loadSum.map((s, h) => (enough ? s / loadN[h] : 1));

  const c = x.contract;
  const vastPerDag = (c.contract.vasteLeveringskostenPerMaand * 12 + c.belasting.netbeheerPerJaar - c.belasting.vermindering) / 365;
  const out = new Map<string, MaandKosten & { known: number }>();

  for (const [d, day] of slots) {
    const p1 = day.map(({ t }) => bucket.get(t));
    let total = meterDay.get(d);
    if (!total && p1.every((b) => b)) {
      const sum = (f: (b: HistoryBucket) => number) => p1.reduce((a, b) => a + f(b!), 0);
      total = { impN: sum((b) => b.imp - b.impD), impD: sum((b) => b.impD), expN: sum((b) => b.exp - b.expD), expD: sum((b) => b.expD) };
    }
    const known = day.map(({ t }) => spot.get(t)).filter((p): p is number => p !== undefined);
    if (!total || !known.length) continue;
    const meanSpot = known.reduce((a, b) => a + b, 0) / known.length;

    const pv = pvHours(d, day);
    const imp = total.impN + total.impD;
    const exp = total.expN + total.expD;
    const load = Math.max(0, imp - exp + pv.reduce((a, b) => a + b, 0));
    const w = day.reduce((a, { h }) => a + shape[h], 0);
    const net = day.map(({ h }, i) => (load * shape[h]) / w - pv[i]);
    const dow = new Date(d).getUTCDay();
    // op een feestdag telt de meter alles als dal, net als in het weekend
    const allDal = dow === 0 || dow === 6 || total.impN + total.expN === 0;
    const isDal = day.map(({ h }) => allDal || h >= c.belasting.dalVanafUur || h < 7);

    const hourImp = p1.map((b) => (b && !b.gap ? b.imp : 0));
    const hourExp = p1.map((b) => (b && !b.gap ? b.exp : 0));
    const measured = hourImp.reduce((a, b) => a + b, 0) + hourExp.reduce((a, b) => a + b, 0);
    for (const dal of [false, true]) {
      const open = day.map((_, i) => i).filter((i) => isDal[i] === dal && (!p1[i] || p1[i]!.gap));
      if (!open.length) continue;
      const spread = (target: number, into: number[], weight: (i: number) => number) => {
        const have = into.reduce((a, v, i) => a + (isDal[i] === dal ? v : 0), 0);
        const rest = Math.max(0, target - have);
        const sum = open.reduce((a, i) => a + weight(i), 0);
        for (const i of open) into[i] = sum > 0 ? (rest * weight(i)) / sum : rest / open.length;
      };
      spread(dal ? total.impD : total.impN, hourImp, (i) => Math.max(0, net[i]));
      // meer teruggeleverd dan het verloop voorspelt: dan volgt het de opwek
      const over = open.some((i) => net[i] < 0);
      spread(dal ? total.expD : total.expN, hourExp, (i) => (over ? Math.max(0, -net[i]) : pv[i]));
    }

    const key = d.slice(0, 7);
    let m = out.get(key);
    if (!m) {
      const dim = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0)).getUTCDate();
      out.set(key, (m = { key, days: 0, dim, imp: 0, exp: 0, afname: 0, terug: 0, vast: 0, totaal: 0, gemeten: 0, known: 0 }));
    }
    m.days++;
    m.vast += vastPerDag;
    m.known += measured;
    day.forEach(({ t }, i) => {
      const cost = bucketCost({ t: '', imp: hourImp[i], exp: hourExp[i], impD: 0, expD: 0 }, c, spot.get(t) ?? meanSpot)!;
      m.imp += hourImp[i];
      m.exp += hourExp[i];
      m.afname += cost.imp;
      m.terug += cost.exp;
    });
  }
  return [...out.values()].map(({ known, ...m }) => ({ ...m, totaal: m.afname - m.terug + m.vast, gemeten: m.imp + m.exp > 0 ? known / (m.imp + m.exp) : 0 }));
}

/** Achterstand (plus) of tegoed (min) aan het eind van elke maand, bij een vast voorschot; een deel van een maand telt naar rato. */
export function achterstand(months: MaandKosten[], voorschot: number): number[] {
  let cum = 0;
  return months.map((m) => (cum += m.totaal - (voorschot * m.days) / m.dim));
}
