import { isDemo } from '../lib/mode';
import { DEMO } from './profile.demo';
import { LOCAL } from './profile.local';

/** Wat bij één huishouden hoort en dus niet in de gedeelde code thuishoort. */
export interface Profile {
  /** het contract dat is gekozen per `ingang`; het dashboard rekent de periode daarna hiermee */
  keuze: {
    leverancier: string;
    naam: string;
    ingang: string;
    /** voorschot per maand uit het aanbod */
    voorschotPerMaand: number;
    /** jaarkosten volgens het aanbod */
    jaarkostenAanbod: number;
  };
  /** besparing op de warmtevraag door nieuwe kozijnen (0-1), zit al in het startpunt */
  kozijnenUitgevoerd: number;
}

/**
 * Verzonnen profiel in de demo, anders je eigen profile.local.ts. De demo-build (`npm run build:demo`) laat het eigen profiel
 * er bij het bouwen helemaal uit. (typeof: scripts met tsx draaien zonder Vite en kennen __DEMO__ niet.)
 */
export const PROFILE: Profile = typeof __DEMO__ !== 'undefined' && __DEMO__ ? DEMO : isDemo() ? DEMO : LOCAL;
