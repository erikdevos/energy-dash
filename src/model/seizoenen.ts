import type { HistoryBucket, MeterDagen } from '../lib/api';
import { dayKeyNL } from '../lib/usageCost';
import type { MaandKosten } from './maandkosten';

/*
 * De grote lijn over meerdere jaren: afname, teruglevering, opwek en huisverbruik per seizoen, en wat elk jaar bij hetzelfde prijspeil
 * zou kosten. Loopt een seizoen nog, dan tellen de eerdere jaren tot en met dezelfde datum, zodat je gelijke perioden vergelijkt.
 */

export const SEIZOENEN = [
  { id: 'begin', label: 'Januari t/m maart', van: 1, tot: 3 },
  { id: 'zomer', label: 'April t/m september', van: 4, tot: 9 },
  { id: 'okt', label: 'Oktober', van: 10, tot: 10 },
  { id: 'eind', label: 'November en december', van: 11, tot: 12 },
] as const;

/** een periode met minder dan dit deel van de dagen laten we weg: dan vergelijk je geen gelijke perioden */
const DEKKING = 0.95;
/** zoveel jaren naast elkaar, de nieuwste telt mee */
const MAX_JAREN = 4;

export interface Dag {
  d: string;
  imp: number;
  exp: number;
  /** opwek, null als de omvormer die dag onbekend is */
  pv: number | null;
}

export type Maat = 'afname' | 'huis' | 'opwek' | 'terug';

export interface Periode {
  jaar: number;
  dagen: number;
  /** kWh per maat; null als er te weinig dagen gemeten zijn */
  kwh: Record<Maat, number | null>;
}

export interface Seizoen {
  id: string;
  label: string;
  /** het seizoen loopt nog: alle jaren tellen tot en met deze datum (mm-dd) */
  totEnMet: string | null;
  perioden: Periode[];
}

/** Gemeten dagen: de meterstanden van de leverancier, aangevuld met dagen die de P1-meter helemaal kent. */
export function gemetenDagen(meter: MeterDagen, hours: HistoryBucket[], solar: Array<{ d: string; kwh: number }>, through: string): Dag[] {
  const pv = new Map(solar.map((s) => [s.d, s.kwh]));
  const out = new Map<string, Dag>();
  const p1 = new Map<string, { imp: number; exp: number; n: number }>();
  for (const b of hours) {
    const d = dayKeyNL(Date.parse(b.t));
    const x = p1.get(d) ?? { imp: 0, exp: 0, n: 0 };
    p1.set(d, { imp: x.imp + b.imp, exp: x.exp + b.exp, n: x.n + 1 });
  }
  // 23 uur: de dag waarop de zomertijd ingaat
  for (const [d, x] of p1) if (x.n >= 23) out.set(d, { d, imp: x.imp, exp: x.exp, pv: pv.get(d) ?? null });
  for (const m of meter.days) out.set(m.d, { d: m.d, imp: m.afnameNormaal + m.afnameDal, exp: m.terugNormaal + m.terugDal, pv: pv.get(m.d) ?? m.pv ?? null });
  return [...out.values()].filter((x) => x.d <= through).sort((a, b) => a.d.localeCompare(b.d));
}

const lengte = (jaar: number, van: string, tot: string) => Math.round((Date.parse(`${jaar}-${tot}`) - Date.parse(`${jaar}-${van}`)) / 86_400_000) + 1;
const pad = (n: number) => String(n).padStart(2, '0');
const laatsteDag = (jaar: number, maand: number) => new Date(Date.UTC(jaar, maand, 0)).getUTCDate();

function periode(dagen: Dag[], jaar: number, van: string, tot: string): Periode | null {
  const ds = dagen.filter((x) => x.d >= `${jaar}-${van}` && x.d <= `${jaar}-${tot}`);
  const nodig = lengte(jaar, van, tot) * DEKKING;
  if (ds.length < nodig) return null;
  const metPv = ds.filter((x): x is Dag & { pv: number } => x.pv !== null);
  const zon = metPv.length >= nodig;
  const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((t, x) => t + f(x), 0);
  return {
    jaar,
    dagen: ds.length,
    kwh: {
      afname: sum(ds, (x) => x.imp),
      terug: sum(ds, (x) => x.exp),
      opwek: zon ? sum(metPv, (x) => x.pv) : null,
      huis: zon ? sum(metPv, (x) => x.pv + x.imp - x.exp) : null,
    },
  };
}

export function perSeizoen(dagen: Dag[], through: string): { jaren: number[]; seizoenen: Seizoen[] } {
  const nu = Number(through.slice(0, 4));
  const vandaag = through.slice(5);
  const jaren = Array.from({ length: MAX_JAREN }, (_, i) => nu - MAX_JAREN + 1 + i);
  const seizoenen = SEIZOENEN.map((s): Seizoen => {
    const van = `${pad(s.van)}-01`;
    const einde = (j: number) => `${pad(s.tot)}-${pad(laatsteDag(j, s.tot))}`;
    const loopt = vandaag >= van && vandaag < einde(nu);
    const perioden = jaren.map((j) => periode(dagen, j, van, loopt ? vandaag : einde(j))).filter((p): p is Periode => p !== null);
    return { id: s.id, label: s.label, totEnMet: loopt ? vandaag : null, perioden };
  }).filter((s) => s.perioden.length > 0);
  return { jaren: jaren.filter((j) => seizoenen.some((s) => s.perioden.some((p) => p.jaar === j))), seizoenen };
}

export interface JaarKosten {
  jaar: number;
  totaal: number;
  /** deel van november tot en met maart, zonder vaste kosten */
  winter: number;
}

/**
 * Wat elk jaar zou kosten bij het prijspeil van nu: de gemeten kWh van elke maand maal de gemiddelde prijs die je in die kalendermaand
 * betaalde (en kreeg) volgens de kosten per maand. Zo telt alleen het verschil in verbruik en zon, niet dat in prijs. Alleen (bijna) hele jaren;
 * is het lopende jaar bijna om, dan tellen alle jaren tot en met dezelfde datum.
 */
export function jaarKosten(dagen: Dag[], maanden: MaandKosten[], jaren: number[], through: string): { jaren: JaarKosten[]; totEnMet: string | null } {
  const perMaand = new Map(maanden.map((m) => [m.key.slice(5), m]));
  const nu = Number(through.slice(0, 4));
  const bijnaOm = through.slice(5) >= '12-15' && through.slice(5) < '12-31';
  const tot = bijnaOm ? through.slice(5) : '12-31';
  const out: JaarKosten[] = [];
  if (perMaand.size === 12) {
    for (const jaar of jaren) {
      if (jaar === nu && !bijnaOm && through.slice(5) !== '12-31') continue;
      if (!periode(dagen, jaar, '01-01', tot)) continue;
      let totaal = 0;
      let winter = 0;
      for (const x of dagen) {
        if (x.d < `${jaar}-01-01` || x.d > `${jaar}-${tot}`) continue;
        const m = perMaand.get(x.d.slice(5, 7))!;
        // een maand zonder teruglevering heeft geen prijs; dan telt die paar kWh voor niets
        const v = x.imp * (m.imp > 0 ? m.afname / m.imp : 0) - x.exp * (m.exp > 0 ? m.terug / m.exp : 0);
        totaal += v + m.vast / m.days;
        const mo = Number(x.d.slice(5, 7));
        if (mo >= 11 || mo <= 3) winter += v;
      }
      out.push({ jaar, totaal, winter });
    }
  }
  return { jaren: out, totEnMet: bijnaOm ? tot : null };
}
