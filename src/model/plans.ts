import { FLEX_OVERDAG, metAirco } from './keuzes';
import { KOZIJNEN_UITGEVOERD } from './defaults';
import type { Scenario } from './types';

/** Je startpunt met de overige maatregelen (airco, kozijnen, apparaten overdag), om een batterij tegen af te zetten. */
export function applyMyPlans(s: Scenario, start: Scenario): Scenario {
  const a = metAirco(s);
  return {
    ...a,
    verbruik: {
      ...a.verbruik,
      isolatieBesparing: Math.max(start.verbruik.isolatieBesparing, KOZIJNEN_UITGEVOERD),
      flexNaarZon: Math.max(start.verbruik.flexNaarZon, FLEX_OVERDAG),
    },
  };
}
