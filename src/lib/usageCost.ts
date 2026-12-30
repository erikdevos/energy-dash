import type { Scenario } from '../model/types';
import { effectiveFixedFeedIn } from '../model/simulate';
import type { HistoryBucket } from './api';

const BTW = 1.21;

/** Welk contract wanneer geldt: `nu` tot de einddatum, daarna `straks`. */
export interface UsageContracts {
  nu: Scenario;
  straks?: Scenario;
  /** eerste dag van `straks`, jjjj-mm-dd */
  vanaf?: string;
}

export const dayKeyNL = (t: number) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });

export const contractAt = (c: UsageContracts, t: number): Scenario => (c.straks && c.vanaf && dayKeyNL(t) >= c.vanaf ? c.straks : c.nu);

export interface UsageCost {
  /** wat je voor de afname betaalt en wat de teruglevering oplevert (€, kan bij negatieve prijzen onder nul zijn) */
  imp: number;
  exp: number;
}

/**
 * Kosten van een vak van hooguit een uur, zelfde regels als het model (hourlyPrices in simulate.ts). Met saldering telt terugleveren
 * tegen je eigen tarief, min de terugleverkosten. `spot` is de beursprijs van dat uur excl. btw; null als die nog niet bekend is.
 */
export function bucketCost(b: HistoryBucket, s: Scenario, spot: number | undefined): UsageCost | null {
  const c = s.contract;
  const eb = s.belasting.energiebelasting;
  const fee = c.terugleverkostenAan ? c.terugleverkostenPerKwh : 0;
  const netted = s.regime === 'saldering';
  if (c.type === 'dynamisch') {
    if (spot === undefined) return null;
    const base = spot * (netted ? BTW : 1) - c.terugleverOpslag;
    const back = (base > 0 ? base * (1 + (c.terugleverBonus ?? 0)) : base) + (netted ? eb : 0);
    return { imp: b.imp * (spot * BTW + c.opslag + eb), exp: b.exp * (back - fee) };
  }
  const own = (kwh: number, dal: number) => (kwh - dal) * (c.tariefNormaal + eb) + dal * (c.tariefDal + eb);
  return { imp: own(b.imp, b.impD), exp: (netted ? own(b.exp, b.expD) : b.exp * effectiveFixedFeedIn(s)) - b.exp * fee };
}
