import { PROFILE } from './profile';
import type { Scenario } from './types';

/*
 * Tarieven en regels met bron (stand 1 januari 2027). Alles incl. 21% BTW tenzij anders vermeld.
 * Waarden met "aanname" of "mock" zijn géén feiten: vervang ze door je eigen gegevens.
 */

export const BELASTING = {
  2026: {
    // Rijksoverheid / ANWB: EB schijf 1 2026 € 0,09161 excl. BTW
    energiebelasting: 0.11085,
    vermindering: 628.96,
    bron: 'Energiebelasting 2026 (rijksoverheid.nl, anwb.nl)',
  },
  2027: {
    // Belastingplan 2027, op 15 december 2026 aangenomen door de Eerste Kamer: € 0,08802 en € 519,58 excl. BTW
    energiebelasting: 0.1065,
    vermindering: 628.69,
    bron: 'Energiebelasting 2027 (rijksoverheid.nl, Belastingplan 2027)',
  },
} as const;

/** Netbeheerkosten per jaar voor een aansluiting tot en met 3x25A. */
export const NETBEHEER = {
  2026: {
    Liander: 478.04, // liander.nl tarievenblad 2026
    Stedin: 476.76, // via keuze.nl, niet geverifieerd bij Stedin zelf
    Enexis: 475.84, // via keuze.nl, niet geverifieerd bij Enexis zelf
  },
  2027: {
    // maximumtarieven van de ACM (tarievenbesluiten 2027): aansluiting + capaciteit + vastrecht + meter, plus 21% BTW
    Liander: 582.45, // 45,04 + 382,52 + 17,99 + 35,81
    Stedin: 556.85, // 53,60 + 346,00 + 18,00 + 42,61
    Enexis: 550.19, // 47,58 + 363,88 + 18,00 + 25,24
  },
} as const;

export type Netbeheerder = keyof (typeof NETBEHEER)[2026];

/** Greenchoice 1 jaar vast (keuze.nl, 7-10-2026): € 0,29411 all-in, dus kaal = all-in minus EB 2026. */
const GC_ALLIN_2026 = 0.29411;
const GC_KAAL = Math.round((GC_ALLIN_2026 - BELASTING[2026].energiebelasting) * 1e5) / 1e5;

/**
 * Overig basisverbruik (kWh per jaar), de hele dag en nacht even groot: het verschil tussen je echte verbruik in de zomer,
 * als de verwarming vrijwel uit staat, en wat het model aan huishouden, boiler en wassen kent (standby, vriezer, verliezen).
 * Stem het af op je eigen metingen; 0 = niet gebruikt.
 */
export const OVERIG_BASISVERBRUIK = 0;

export const BASE_SCENARIO: Scenario = {
  regime: 'saldering',
  contract: {
    type: 'vast',
    tariefNormaal: GC_KAAL,
    tariefDal: GC_KAAL,
    terugleververgoeding: 0.15, // Greenchoice vast, keuze.nl
    opslag: 0.018, // Tibber inkoopvergoeding incl. BTW
    terugleverOpslag: 0.018, // Tibber verkoopvergoeding
    terugleverBonus: 0,
    prijsSchaal: 1,
    vasteLeveringskostenPerMaand: 9.32, // Greenchoice, gaslicht.com
    terugleverkostenAan: true,
    terugleverkostenPerKwh: 0.136, // Greenchoice volgens keuze.nl, niet bevestigd door Greenchoice zelf
    afschakelenBijNegatief: true,
  },
  belasting: {
    energiebelasting: BELASTING[2026].energiebelasting,
    vermindering: BELASTING[2026].vermindering,
    netbeheerPerJaar: NETBEHEER[2026].Liander,
    minVergoedingFractie: 0.5, // Wet beëindiging salderingsregeling, art. 2.34 lid 9, t/m 2029
    dalVanafUur: 23,
  },
  zon: {
    panelen: 20,
    wpPerPaneel: 405,
    opbrengstFactor: 1,
  },
  verbruik: {
    basisKwh: 2800, // aanname: gezin, wordt geschaald op de jaarnota's
    flexKwh: 800, // aanname: wassen/drogen voor een gezin
    overigKwh: OVERIG_BASISVERBRUIK,
    basisOverdag: 0,
    flexNaarZon: 0.2,
    verwarmingKwh: 1800, // aanname: elektrische radiatoren, wordt geschaald op de jaarnota's
    isolatieBesparing: 0,
    aircoAandeel: 0,
    aircoScop: PROFILE.airco.scop, // fabrikanten noemen vaak SCOP 5,0; in de praktijk bij 0-5 graden vaak 3,0-4,0
    aircoVermogenKw: PROFILE.airco.vermogenKw, // airco van 3,5 kW (koelen) levert ca. 4,0 kW verwarming
    // Pelletkachel zodra het koud wordt (daggemiddelde onder de drempel) als je thuis bent; 's nachts en als je weg bent
    // verwarmen de radiatoren. Drempel en aandeel zijn voorbeeldwaarden: stem ze af op je eigen dagverbruik. Prijs is een aanname.
    pellet: { aan: true, onderTemp: 14, aandeel: 0.85, overdagWerkdagen: true, prijsPerKg: 0.4 },
    thermostaatDag: 19.5,
    thermostaatNacht: 17.5,
    koelenKwh: 0,
    aircoPrijs: 3000, // aanname, indicatief incl. installatie
    // aanname: elektrische boiler van 80 L, gemiddeld een halve boiler per dag (ca. 860 kWh per jaar) plus het stilstandsverlies hieronder;
    // wordt geschaald op de jaarnota's
    warmwaterKwh: 1170,
    boilerStilstandKwh: 315, // 36 W nullastverlies (handleiding van de fabrikant) x 8760 uur; zonder vermelde ΔT en op stand 1 waarschijnlijk lager
    warmwaterTiming: 'naGebruik',
    boiler: 'huidig',
    boilerPrijs: 3150, // Daikin Altherma M HW 200 L (EKHHE200CV37): richtprijs incl. installatie € 2.900-3.400, midden; nog geen offerte
    boilerCop: 2.8, // aanname voor het seizoensgemiddelde; de fabrikant geeft een hogere COP onder testomstandigheden
    boilerSubsidie: 725, // ISDE-bedrag voor een warmtepompboiler indicatief; voor dit model nog niet bij RVO gecontroleerd
  },
  ev: {
    aan: false,
    kmPerJaar: 15000,
    kwhPer100km: 17,
    laadvermogenKw: 11,
    strategie: 'goedkoop',
    thuisWerkdagen: 1,
  },
  batterij: {
    aan: false,
    capaciteitKwh: PROFILE.batterij.capaciteitKwh,
    vermogenKw: PROFILE.batterij.vermogenKw,
    rendement: PROFILE.batterij.rendement,
    strategie: 'dynamisch',
    aanschafprijs: PROFILE.batterij.aanschafprijs,
  },
};

export interface ContractPreset {
  id: string;
  label: string;
  short: string;
  apply: (s: Scenario) => Scenario;
}

/**
 * Energiebelasting van dat jaar. De netbeheerkosten van 2026 komen van je jaarnota en blijven staan; voor 2027 gelden de nieuwe
 * tarieven van je netbeheerder (zonder netbeheerder in je profiel blijft het bedrag van de nota staan).
 */
export function withTax(s: Scenario, year: 2026 | 2027): Scenario['belasting'] {
  const { energiebelasting, vermindering } = BELASTING[year];
  const net = year === 2027 && PROFILE.netbeheerder ? { netbeheerPerJaar: NETBEHEER[2027][PROFILE.netbeheerder] } : {};
  return { ...s.belasting, energiebelasting, vermindering, ...net };
}

/** Dynamisch contract: Tibber-tarieven als referentie (tibber.com/nl, september 2026). */
export const DYNAMISCH = { opslag: 0.018, terugleverOpslag: 0.018, terugleverBonus: 0, vasteLeveringskostenPerMaand: 6.99 };

/**
 * Zonneplan dynamisch, per 1-1-2027 (tarieven uit het aanbod van december 2026; zelfde cijfers als in data/leveranciers.json).
 * Teruglevering: marktprijs plus 2 ct inkoopvergoeding, daarover 10% Zonnebonus; geen terugleverkosten.
 */
export const ZONNEPLAN = { opslag: 0.02, terugleverOpslag: -0.02, terugleverBonus: 0.1, vasteLeveringskostenPerMaand: 6.25 };

/** Je contract sinds `ingang`; de periode ervoor rekent het dashboard met het oude contract van de jaarnota. De waarden staan in profile.ts. */
export const KEUZE = PROFILE.keuze;

/**
 * Contract- en regelpakketten. Ze laten je huishouden (zon, verbruik, auto, batterij) ongemoeid.
 * "huidig" is het contract zoals het op de laatste jaarnota staat: het vaste contract met saldering dat eind 2026 afliep.
 */
export function makePresets(huidig: Scenario['contract']): ContractPreset[] {
  const eigenVast = {
    type: 'vast' as const,
    tariefNormaal: huidig.tariefNormaal,
    tariefDal: huidig.tariefDal,
    vasteLeveringskostenPerMaand: huidig.vasteLeveringskostenPerMaand,
  };
  const dynamisch = { type: 'dynamisch' as const, ...DYNAMISCH, terugleverkostenAan: false };
  const zonneplan = { type: 'dynamisch' as const, ...ZONNEPLAN, terugleverkostenAan: false };
  return [
    {
      id: 'nu',
      label: '2026 · vast contract · met saldering (afgelopen)',
      short: '2026',
      apply: (s) => ({
        ...s,
        regime: 'saldering',
        belasting: withTax(s, 2026),
        contract: {
          ...s.contract,
          ...eigenVast,
          terugleververgoeding: huidig.terugleververgoeding,
          terugleverkostenAan: huidig.terugleverkostenAan,
          terugleverkostenPerKwh: huidig.terugleverkostenPerKwh,
        },
      }),
    },
    {
      id: 'dyn2026',
      label: '2026 · dynamisch · met saldering',
      short: 'Dynamisch 2026',
      apply: (s) => ({ ...s, regime: 'saldering', belasting: withTax(s, 2026), contract: { ...s.contract, ...dynamisch } }),
    },
    {
      id: 'dyn2027',
      label: '2027 · Zonneplan dynamisch (jouw contract) · zonder saldering',
      short: 'Zonneplan',
      apply: (s) => ({ ...s, regime: 'geenSaldering', belasting: withTax(s, 2027), contract: { ...s.contract, ...zonneplan } }),
    },
  ];
}

export const DEFAULT_LOCATION = { lat: 52.09, lon: 5.12, angle: 35, orientation: 'zuid' };
/** Besparing op de warmtevraag door nieuwe kozijnen (0-1); zit al in het startpunt. De waarde staat in profile.ts. */
export const KOZIJNEN_UITGEVOERD = PROFILE.kozijnenUitgevoerd;
/** Prijsjaar 2026 is de rollende set 'laatste 12 maanden' (zie server/prices.ts). */
export const ROLLING_PRICE_YEAR = 2026;
/** Standaard rekenen we met de echte beursprijzen van de laatste 12 maanden; een volledig kalenderjaar (2025) blijft te kiezen als vergelijking. */
export const DEFAULT_PRICE_YEAR = ROLLING_PRICE_YEAR;
/** Naam van een prijsjaar in lopende tekst ('beursprijzen van ...'); `kort` voor badges. */
export function priceLabel(year: number, kort = false): string {
  if (year === ROLLING_PRICE_YEAR) return kort ? 'laatste 12 mnd' : 'de laatste 12 maanden';
  return String(year);
}
/** Weerjaar 2026 is de rollende set 'laatste 12 maanden': het echte weer van Open-Meteo (zie server/pvgis.ts). */
export const ROLLING_WEATHER_YEAR = 2026;
/**
 * Standaard rekenen we met het echte weer van de laatste 12 maanden, want dat hoort bij je gemeten maanden en
 * bij de prijsset. Een gemiddeld satellietjaar van PVGIS (tot en met 2023) blijft te kiezen als vergelijking.
 */
export const DEFAULT_WEATHER_YEAR = ROLLING_WEATHER_YEAR;
/**
 * Satellietjaar voor als je het echte weer wilt vervangen door een ander jaar. 2020 en 2022 passen even goed bij de
 * gemeten maanden; 2020 geeft de middelste schatting voor de verwarming (2022 de laagste, 2021 de hoogste).
 */
export const PVGIS_YEAR = 2020;
/** Naam van een weerjaar voor in badges. */
export function weatherLabel(year: number): string {
  return year === ROLLING_WEATHER_YEAR ? 'laatste 12 mnd' : String(year);
}

export function clone<T>(v: T): T {
  return structuredClone(v);
}
