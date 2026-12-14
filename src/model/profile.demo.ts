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
  kozijnenUitgevoerd: 0,
};
