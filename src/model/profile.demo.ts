import type { Profile } from './profile';

/** Verzonnen huishouden voor de online demo. Geen enkel getal hier hoort bij een echt huishouden. */
export const DEMO: Profile = {
  keuze: {
    leverancier: 'Zonneplan',
    naam: 'dynamisch',
    ingang: '2027-01-01',
    /** hoort bij het verzonnen aanbod in src/demo/api.ts (jaarkosten / 12) */
    voorschotPerMaand: 58.58,
    jaarkostenAanbod: 703,
  },
  netbeheerder: 'Liander',
  kozijnenUitgevoerd: 0,
  airco: { aandeel: 0.55, scop: 4.0, vermogenKw: 4.0 },
  batterij: {
    naam: 'Thuisbatterij',
    nominaalKwh: 4,
    capaciteitKwh: 3.6,
    vermogenKw: 0.8,
    groepKw: 2,
    rendement: 0.83,
    aanschafprijs: 1100,
    uitbreidingPrijs: 900,
  },
};
