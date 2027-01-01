import type { Jaarnota, MeterstandData } from '../lib/api';
import { calendarFor, HOURS } from './calendar';
import { feedInCosts, flowSums, salderen, type FlowSums } from './costs';
import type { Outcome, Scenario } from './types';

/**
 * Afrekening van het contract dat op de einddatum afliep (hier 1-1-2027, tegelijk met het einde van de saldering): van het eind
 * van de laatste jaarnota tot die datum. Het verbruik volgt uit de meterstand op de einddatum; zonder die stand uit het model.
 */
export interface Settlement {
  van: string;
  tot: string;
  dagen: number;
  maanden: number;
  /** de meterstand op de einddatum; ontbreekt als het verbruik uit het model komt */
  eindstand?: NonNullable<MeterstandData['stand']>;
  totaal: FlowSums;
  stroom: number;
  energiebelasting: number;
  vergoeding: number;
  /** terugleverkosten van de leverancier (0 als die niet gelden) */
  terugleverkosten: number;
  vast: number;
  netbeheer: number;
  vermindering: number;
  kosten: number;
  termijnen: number;
  /** waarvan al gefactureerd volgens de termijnnota's */
  termijnenGefactureerd: number;
  maandenGefactureerd: number;
  /** positief = bijbetalen, negatief = terugkrijgen */
  saldo: number;
}

const DAY = 86_400_000;

/** ISO-datum (YYYY-MM-DD) als lokale middernacht, niet als UTC. */
function localDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dayOfYear(d: Date): number {
  const start = Date.UTC(d.getFullYear(), 0, 1);
  const leap = d.getFullYear() % 4 === 0;
  let n = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - start) / DAY);
  if (leap && n >= 59) n -= 1;
  return Math.max(0, Math.min(364, n));
}

function monthsBetween(a: Date, b: Date): number {
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
}

/** Model-uren voor een datumbereik binnen één kalenderjaar (het model kent één jaar). */
function modelRange(s: Scenario, o: Outcome, year: number, from: Date, to: Date): FlowSums {
  const cal = calendarFor(year);
  const startDay = dayOfYear(from);
  const endDay = dayOfYear(new Date(to.getTime() - 1));
  let a = cal.dayStart[startDay];
  if (from.getHours() > 0) a += from.getHours();
  const b = endDay + 1 < cal.dayStart.length ? cal.dayStart[endDay + 1] : HOURS;
  return flowSums(s, o.sim, year, Math.min(a, b), b);
}

export function projectSettlement(
  s: Scenario,
  outcome: Outcome,
  priceYear: number,
  nota: Jaarnota,
  einddatum: string,
  termijnbedrag: number,
  eindstand: MeterstandData['stand'],
  gefactureerd: Array<{ maand: string; bedrag: number }> = [],
): Settlement | null {
  const van = localDate(nota.periode.tot);
  const tot = localDate(einddatum);
  if (!(tot > van)) return null;
  const dagen = Math.round((tot.getTime() - van.getTime()) / DAY);
  const maanden = monthsBetween(van, tot);

  // Gemeten: de stand op de einddatum min de eindstand van de nota (DSMR: tarief 1 = dal, 2 = normaal).
  const m = nota.meterstandenEind;
  const gemeten: FlowSums | null =
    eindstand && m
      ? {
          impN: eindstand.meter.importT2 - m.leveringNormaal,
          impD: eindstand.meter.importT1 - m.leveringDal,
          expN: eindstand.meter.exportT2 - m.terugleveringNormaal,
          expD: eindstand.meter.exportT1 - m.terugleveringDal,
        }
      : null;
  const totaal = gemeten ?? modelRange(s, outcome, priceYear, van, tot);

  const n = salderen(s, totaal);
  const fractie = dagen / 365;
  const vast = s.contract.vasteLeveringskostenPerMaand * 12 * fractie;
  const netbeheer = s.belasting.netbeheerPerJaar * fractie;
  const vermindering = s.belasting.vermindering * fractie;
  const terugleverkosten = feedInCosts(s, totaal.expN + totaal.expD);
  const kosten = n.levering + n.energiebelasting - n.vergoeding + terugleverkosten + vast + netbeheer - vermindering;
  // Gefactureerde termijnen binnen de periode tellen echt; voor de overige maanden het ingestelde bedrag.
  const inPeriode = gefactureerd.filter((t) => {
    const d = localDate(`${t.maand}-01`);
    return d >= van && d < tot;
  });
  const termijnenGefactureerd = inPeriode.reduce((a, t) => a + t.bedrag, 0);
  const termijnen = termijnenGefactureerd + termijnbedrag * Math.max(0, maanden - inPeriode.length);
  return {
    van: nota.periode.tot,
    tot: einddatum,
    dagen,
    maanden,
    ...(gemeten && eindstand ? { eindstand } : {}),
    totaal,
    stroom: n.levering,
    energiebelasting: n.energiebelasting,
    vergoeding: n.vergoeding,
    terugleverkosten,
    vast,
    netbeheer,
    vermindering,
    kosten,
    termijnen,
    termijnenGefactureerd,
    maandenGefactureerd: inPeriode.length,
    saldo: kosten - termijnen,
  };
}
