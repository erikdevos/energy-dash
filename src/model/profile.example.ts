import type { Profile } from './profile';

/**
 * Startpunt voor je eigen profiel. `npm install` kopieert dit bestand naar profile.local.ts (staat in .gitignore) als dat
 * nog niet bestaat; pas die kopie aan met je eigen gekozen contract. Dit voorbeeld bevat verzonnen waarden.
 */
export const LOCAL: Profile = {
  keuze: {
    leverancier: 'Zonneplan',
    naam: 'dynamisch',
    ingang: '2027-01-01',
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
