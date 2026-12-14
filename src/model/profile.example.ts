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
  kozijnenUitgevoerd: 0,
};
