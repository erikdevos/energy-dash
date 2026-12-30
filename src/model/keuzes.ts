import { BASE_SCENARIO, type ContractPreset } from './defaults';
import { PROFILE } from './profile';
import type { Scenario } from './types';

/*
 * De keuzes voor 2027. Wat al gekozen is (contract, airco, batterij) vormt samen de basis; daarnaast is er een lijst met wat
 * nog open is. Overzicht, Doel 2027 en Scenario's rekenen allemaal met de waarden van hier.
 *
 * Airco: hij hangt straks in de woonkamer en neemt daar grotendeels de radiator over. Dat is niet alle elektrische verwarming:
 * volgens de metingen van november en december 2026 is de woonkamer ca. 65% van de radiatorstroom. Met 85% daarvan komt het
 * aandeel op ca. 55%.
 */

export const AIRCO = PROFILE.airco;
export const BATTERIJ = PROFILE.batterij;
/** deel van wassen, drogen en vaatwassen dat overdag draait als je daarop let */
export const FLEX_OVERDAG = 0.7;

const metVerbruik = (s: Scenario, v: Partial<Scenario['verbruik']>): Scenario => ({ ...s, verbruik: { ...s.verbruik, ...v } });

export const metAirco = (s: Scenario): Scenario => metVerbruik(s, { aircoAandeel: AIRCO.aandeel, aircoScop: AIRCO.scop, aircoVermogenKw: AIRCO.vermogenKw });
export const metBatterij = (s: Scenario): Scenario => ({ ...s, batterij: { ...BASE_SCENARIO.batterij, aan: true } });

/** De basis voor 2027: je huishouden van nu met de keuzes die al gemaakt zijn. */
export const maakBasis = (start: Scenario, contract: ContractPreset): Scenario => contract.apply(metBatterij(metAirco(start)));

/** Alleen het contract en de regels wisselen; je huishouden en je aannames over de markt blijven staan. */
export function metContract(s: Scenario, start: Scenario, contract: ContractPreset): Scenario {
  const c = contract.apply(start);
  return {
    ...s,
    regime: c.regime,
    belasting: { ...s.belasting, energiebelasting: c.belasting.energiebelasting, vermindering: c.belasting.vermindering },
    contract: { ...c.contract, prijsSchaal: s.contract.prijsSchaal, afschakelenBijNegatief: s.contract.afschakelenBijNegatief },
  };
}

export interface Keuze {
  id: string;
  label: string;
  /** al gekozen, of nog open */
  soort: 'gekozen' | 'open';
  detail: string;
  aan: (s: Scenario, start: Scenario) => boolean;
  zet: (s: Scenario, start: Scenario, aan: boolean) => Scenario;
  /** waarom deze keuze nu niets te kiezen heeft; null als hij wel kan */
  geblokkeerd?: (s: Scenario) => string | null;
  /** wat het kost, voor de terugverdientijd */
  prijs?: (s: Scenario) => number;
}

const zonderBatterij = (s: Scenario) => (s.batterij.aan ? null : 'zet eerst de batterij aan');
const dubbel = BATTERIJ.capaciteitKwh * 2;
const euro = (v: number) => `€ ${Math.round(v).toLocaleString('nl-NL')}`;

export const KEUZES: Keuze[] = [
  {
    id: 'airco',
    label: 'Airco',
    soort: 'gekozen',
    detail: `neemt ${Math.round(AIRCO.aandeel * 100)}% van de warmte over`,
    aan: (s, b) => s.verbruik.aircoAandeel > b.verbruik.aircoAandeel,
    zet: (s, b, aan) => (aan ? metAirco(s) : metVerbruik(s, { aircoAandeel: b.verbruik.aircoAandeel })),
    prijs: (s) => s.verbruik.aircoPrijs,
  },
  {
    id: 'batterij',
    label: `Batterij van ${BATTERIJ.nominaalKwh} kWh`,
    soort: 'gekozen',
    detail: 'op een gewoon stopcontact',
    aan: (s) => s.batterij.aan,
    zet: (s, _b, aan) => (aan ? metBatterij(s) : { ...s, batterij: { ...s.batterij, aan: false } }),
    prijs: (s) => s.batterij.aanschafprijs,
  },
  {
    id: 'wpboiler',
    label: 'Warmtepompboiler, op zonuren',
    soort: 'open',
    detail: 'vervangt de huidige boiler en warmt overdag op',
    aan: (s) => s.verbruik.boiler === 'warmtepomp',
    zet: (s, b, aan) => metVerbruik(s, aan ? { boiler: 'warmtepomp', warmwaterTiming: 'zon' } : { boiler: b.verbruik.boiler, warmwaterTiming: b.verbruik.warmwaterTiming }),
    prijs: (s) => Math.max(0, s.verbruik.boilerPrijs - s.verbruik.boilerSubsidie),
  },
  {
    id: 'boilerzon',
    label: 'Huidige boiler op zonuren',
    soort: 'open',
    detail: 'met een geschikte tijdschakelaar, tussen 11 en 15 uur',
    aan: (s) => s.verbruik.boiler !== 'warmtepomp' && s.verbruik.warmwaterTiming === 'zon',
    zet: (s, b, aan) => metVerbruik(s, { warmwaterTiming: aan ? 'zon' : b.verbruik.warmwaterTiming }),
    geblokkeerd: (s) => (s.verbruik.boiler === 'warmtepomp' ? 'zit al in de warmtepompboiler' : null),
  },
  {
    id: 'overdag',
    label: 'Was, droger en vaatwasser overdag',
    soort: 'open',
    detail: `${Math.round(FLEX_OVERDAG * 100)}% tussen 11 en 15 uur`,
    aan: (s, b) => s.verbruik.flexNaarZon > b.verbruik.flexNaarZon,
    zet: (s, b, aan) => metVerbruik(s, { flexNaarZon: aan ? Math.max(FLEX_OVERDAG, b.verbruik.flexNaarZon) : b.verbruik.flexNaarZon }),
  },
  {
    id: 'thermostaat',
    label: 'Thermostaat een graad lager',
    soort: 'open',
    detail: 'op de radiatoren, dag en nacht',
    aan: (s, b) => s.verbruik.thermostaatDag < b.verbruik.thermostaatDag,
    zet: (s, b, aan) => metVerbruik(s, { thermostaatDag: b.verbruik.thermostaatDag - (aan ? 1 : 0), thermostaatNacht: b.verbruik.thermostaatNacht - (aan ? 1 : 0) }),
  },
  {
    id: 'uitbreiding',
    label: `Batterij uitbreiden naar ${BATTERIJ.nominaalKwh * 2} kWh`,
    soort: 'open',
    detail: 'met een extra module',
    aan: (s) => s.batterij.aan && s.batterij.capaciteitKwh >= dubbel,
    zet: (s, _b, aan) => ({
      ...s,
      batterij: { ...s.batterij, capaciteitKwh: aan ? dubbel : BATTERIJ.capaciteitKwh, aanschafprijs: BATTERIJ.aanschafprijs + (aan ? BATTERIJ.uitbreidingPrijs : 0) },
    }),
    geblokkeerd: zonderBatterij,
    prijs: () => BATTERIJ.uitbreidingPrijs,
  },
  {
    id: 'groep',
    label: 'Eigen groep voor de batterij',
    soort: 'open',
    detail: `${BATTERIJ.groepKw.toLocaleString('nl-NL')} kW in plaats van ${BATTERIJ.vermogenKw.toLocaleString('nl-NL')} kW; kosten van de installateur niet meegerekend`,
    aan: (s) => s.batterij.aan && s.batterij.vermogenKw >= BATTERIJ.groepKw,
    zet: (s, _b, aan) => ({ ...s, batterij: { ...s.batterij, vermogenKw: aan ? BATTERIJ.groepKw : BATTERIJ.vermogenKw } }),
    geblokkeerd: zonderBatterij,
  },
  {
    id: 'pellet',
    label: 'Pelletkachel blijft uit',
    soort: 'open',
    detail: 'de pellets die je dan niet koopt, tellen niet mee',
    aan: (s, b) => b.verbruik.pellet.aan && !s.verbruik.pellet.aan,
    zet: (s, _b, aan) => metVerbruik(s, { pellet: { ...s.verbruik.pellet, aan: !aan } }),
  },
  {
    id: 'auto',
    label: 'Elektrische auto',
    soort: 'open',
    detail: `${BASE_SCENARIO.ev.kmPerJaar.toLocaleString('nl-NL')} km per jaar, thuis geladen; bespaarde brandstof telt niet mee`,
    aan: (s) => s.ev.aan,
    zet: (s, _b, aan) => ({ ...s, ev: { ...s.ev, aan } }),
  },
];

/** Omschrijving van de investering, met de terugverdientijd als die er is. */
export function terugverdien(prijs: number, perJaar: number): string {
  if (perJaar < 1) return `${euro(prijs)}, verdient zich niet terug`;
  return `${euro(prijs)}, terug in ca. ${Math.round(prijs / perJaar)} jaar`;
}
