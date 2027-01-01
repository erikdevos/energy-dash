import { isDemo } from '../lib/mode';
import { DEMO } from './profile.demo';
import { LOCAL } from './profile.local';
import type { Netbeheerder } from './defaults';

/** Wat bij één huishouden hoort en dus niet in de gedeelde code thuishoort. */
export interface Profile {
  /** je contract sinds `ingang`; de periode ervoor rekent met het contract van de laatste jaarnota */
  keuze: {
    leverancier: string;
    naam: string;
    ingang: string;
    /** voorschot per maand uit het aanbod */
    voorschotPerMaand: number;
    /** jaarkosten volgens het aanbod */
    jaarkostenAanbod: number;
  };
  /** je netbeheerder, voor de netbeheerkosten vanaf 2027; leeg = het bedrag van je laatste jaarnota */
  netbeheerder?: Netbeheerder;
  /** besparing op de warmtevraag door nieuwe kozijnen (0-1), zit al in het startpunt */
  kozijnenUitgevoerd: number;
  /** de gekozen airco: welk deel van de warmte hij overneemt, met welk seizoensrendement en vermogen */
  airco: { aandeel: number; scop: number; vermogenKw: number };
  /** de gekozen thuisbatterij; het model rekent met de bruikbare capaciteit */
  batterij: {
    naam: string;
    /** capaciteit volgens de verkoper (kWh), alleen voor de naam op het scherm */
    nominaalKwh: number;
    capaciteitKwh: number;
    /** vermogen op een gewoon stopcontact en op een eigen groep (kW) */
    vermogenKw: number;
    groepKw: number;
    /** heen en terug (0-1) */
    rendement: number;
    aanschafprijs: number;
    /** prijs van een extra module van dezelfde grootte */
    uitbreidingPrijs: number;
  };
}

/**
 * Verzonnen profiel in de demo, anders je eigen profile.local.ts. De demo-build (`npm run build:demo`) laat het eigen profiel
 * er bij het bouwen helemaal uit. (typeof: scripts met tsx draaien zonder Vite en kennen __DEMO__ niet.)
 */
export const PROFILE: Profile = typeof __DEMO__ !== 'undefined' && __DEMO__ ? DEMO : isDemo() ? DEMO : LOCAL;
