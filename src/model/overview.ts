import { run } from './costs';
import { KEUZE, type ContractPreset } from './defaults';
import { FLEX_OVERDAG, metAirco, metBatterij } from './keuzes';
import type { Outcome, Scenario, YearData } from './types';

/*
 * Het verhaal achter het overzicht: van je kosten in 2026 met saldering, via het nieuwe contract zonder saldering, naar een
 * jaar met je plannen, en wat elk plan daarvan terugwint.
 */

/** De kozijnen zijn al geplaatst en zitten in het startpunt (KOZIJNEN_UITGEVOERD), dus geen plan meer. */
export type PlanId = 'airco' | 'overdag' | 'batterij';

export const PLAN_LABELS: Record<PlanId, string> = {
  airco: 'Airco',
  overdag: 'Apparaten overdag',
  batterij: 'Thuisbatterij',
};

export function planOn(s: Scenario, start: Scenario, id: PlanId): boolean {
  const v = s.verbruik;
  const b = start.verbruik;
  if (id === 'airco') return v.aircoAandeel > b.aircoAandeel;
  if (id === 'overdag') return v.flexNaarZon > b.flexNaarZon;
  return s.batterij.aan && !start.batterij.aan;
}

/** Eén plan aan- of uitzetten. Aanzetten gebruikt je gekozen waarden (keuzes.ts); uitzetten zet terug naar het startpunt. */
export function setPlan(s: Scenario, start: Scenario, id: PlanId, on: boolean): Scenario {
  const b = start.verbruik;
  if (id === 'batterij') return on ? metBatterij(s) : { ...s, batterij: { ...s.batterij, aan: start.batterij.aan } };
  if (id === 'overdag') return { ...s, verbruik: { ...s.verbruik, flexNaarZon: on ? Math.max(b.flexNaarZon, FLEX_OVERDAG) : b.flexNaarZon } };
  return on ? metAirco(s) : { ...s, verbruik: { ...s.verbruik, aircoAandeel: b.aircoAandeel } };
}

/** Neem de instellingen van één plan over uit `from` (zodat je eigen fijnafstemming meetelt). */
function copyPlan(to: Scenario, from: Scenario, id: PlanId): Scenario {
  const v = from.verbruik;
  if (id === 'batterij') return { ...to, batterij: { ...from.batterij } };
  if (id === 'overdag') return { ...to, verbruik: { ...to.verbruik, flexNaarZon: v.flexNaarZon } };
  return { ...to, verbruik: { ...to.verbruik, aircoAandeel: v.aircoAandeel, aircoScop: v.aircoScop, aircoVermogenKw: v.aircoVermogenKw } };
}

export interface Step {
  label: string;
  detail?: string;
  /** totaal (stand) of verandering t.o.v. de vorige stand, € per jaar */
  value: number;
  kind: 'total' | 'delta';
  /** maak van de rij een schakelaar: zet de maatregel aan of uit */
  toggle?: { on: boolean; onChange: (on: boolean) => void };
}

export const PLAN_ORDER: PlanId[] = ['airco', 'overdag', 'batterij'];

/**
 * Van 2026 (vast contract met saldering) naar je contract van nu, en daarna je plannen één voor één
 * (de airco werkt met de warmtevraag na de kozijnen, die al in het startpunt zitten).
 */
export function roadTo2027(s: Scenario, start: Scenario, in2026: ContractPreset, data: YearData) {
  // je huishouden van nu, met de tarieven en belasting uit je scenario
  const statusQuo: Scenario = { ...start, regime: s.regime, contract: s.contract, belasting: s.belasting };
  const cost = (sc: Scenario) => run(sc, data).total;
  const steps: Step[] = [];
  const before = cost(in2026.apply(start));
  steps.push({ label: '2026', detail: 'vast contract, met saldering', value: before, kind: 'total' });
  let cur = statusQuo;
  const now = cost(cur);
  let prev = now;
  steps.push({ label: 'Einde saldering', detail: `${KEUZE.leverancier} ${KEUZE.naam}, tarieven 2027`, value: now - before, kind: 'delta' });
  for (const id of PLAN_ORDER) {
    if (!planOn(s, start, id)) continue;
    cur = copyPlan(cur, s, id);
    const c = cost(cur);
    steps.push({ label: PLAN_LABELS[id], value: c - prev, kind: 'delta' });
    prev = c;
  }
  // Overige keuzes uit Scenario's (boiler, thermostaat, auto, pelletkachel, ...)
  const all = cost(s);
  if (Math.abs(all - prev) >= 1) steps.push({ label: 'Overige keuzes', detail: 'uit Scenario\'s', value: all - prev, kind: 'delta' });
  steps.push({ label: 'Straks', detail: 'een jaar met deze keuzes', value: all, kind: 'total' });
  return { steps, before, now, end: all };
}

/** Kosten per jaar van een huishouden onder elke contractvorm. */
export function costsPerContract(s: Scenario, presets: ContractPreset[], data: YearData): Record<string, Outcome> {
  return Object.fromEntries(presets.map((p) => [p.id, run(p.apply(s), data)]));
}
