import { join } from 'node:path';
import { DATA_DIR, readJson } from './cache.ts';

/**
 * Dagelijkse meterstanden (Greenchoice, data/meterstanden.json) omgezet naar verbruik per dag.
 * Een stand geldt vanaf 00:00 op de datum, dus het verbruik van dag D is stand(D+1) - stand(D).
 * De standen zijn afgerond op hele kWh: één dag kan ongeveer 1 kWh afwijken, maanden middelen dat weg.
 */
interface Stand {
  datum: string;
  normaal: number;
  dal: number;
  terugNormaal: number;
  terugDal: number;
}

export interface MeterDag {
  /** lokale dag (jjjj-mm-dd) */
  d: string;
  afnameNormaal: number;
  afnameDal: number;
  terugNormaal: number;
  terugDal: number;
  /** opwek van de omvormer die dag (SolarEdge), als bekend */
  pv?: number;
  /** verbruik van het huis: opwek + afname - teruglevering, alleen als de opwek bekend is */
  verbruik?: number;
}

export async function getMeterDays(): Promise<{ from: string; through: string; days: MeterDag[] }> {
  const file = await readJson<{ standen: Stand[] }>(join(DATA_DIR, 'meterstanden.json'));
  const standen = file?.standen ?? [];
  const pvFile = await readJson<{ v: Array<[string, number | null]> }>(join(DATA_DIR, 'solaredge-days.json'));
  const pv = new Map((pvFile?.v ?? []).filter((x): x is [string, number] => x[1] !== null));
  const days: MeterDag[] = [];
  for (let i = 1; i < standen.length; i++) {
    const a = standen[i - 1];
    const b = standen[i];
    if (Date.parse(b.datum) - Date.parse(a.datum) !== 86_400_000) continue; // alleen aansluitende dagen
    const dag: MeterDag = {
      d: a.datum,
      afnameNormaal: b.normaal - a.normaal,
      afnameDal: b.dal - a.dal,
      terugNormaal: b.terugNormaal - a.terugNormaal,
      terugDal: b.terugDal - a.terugDal,
    };
    const opwek = pv.get(a.datum);
    if (opwek !== undefined) {
      dag.pv = opwek;
      dag.verbruik = opwek + dag.afnameNormaal + dag.afnameDal - dag.terugNormaal - dag.terugDal;
    }
    days.push(dag);
  }
  return { from: days[0]?.d ?? '', through: days.at(-1)?.d ?? '', days };
}
