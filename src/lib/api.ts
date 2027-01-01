import { demoApi } from '../demo/api';
import { isDemo } from './mode';
import type { YearData } from '../model/types';

export interface PriceYear {
  year: number;
  source: string;
  prices: number[];
  /** alleen bij de rollende set 'laatste 12 maanden': de periode die echt gemeten is */
  window?: { from: string; till: string };
}

export interface WeatherYear {
  year: number;
  source: string;
  lat: number;
  lon: number;
  orientation: string;
  pvPerKwp: number[];
  tempC: number[];
  /** alleen bij de rollende set 'laatste 12 maanden': de periode die echt gemeten is */
  window?: { from: string; till: string };
  /** gemeten tegenover berekende opbrengst per maand (jan..dec), al verwerkt in pvPerKwp */
  pvMonthFactor?: number[];
}

export interface Location {
  lat: number;
  lon: number;
  angle: number;
  orientation: string;
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

const realApi = {
  prices: (year: number) => get<PriceYear>(`/api/prices?year=${year}`),
  weather: (loc: Location, year: number) =>
    get<WeatherYear>(
      `/api/pv?lat=${loc.lat}&lon=${loc.lon}&angle=${loc.angle}&orientation=${encodeURIComponent(loc.orientation)}&year=${year}`,
    ),
  live: () => get<LiveReading>('/api/live'),
  solar: () => get<SolarData>('/api/solar'),
  solarDays: () => get<SolarDaysData>('/api/solar/days'),
  solarQuarters: () => get<SolarQuartersData>('/api/solar/kwartieren'),
  solarConnect: async (code: string, siteId: string) => {
    const res = await fetch('/api/solar/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, site_id: siteId }) });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `koppelen mislukt (${res.status})`);
  },
  meterstand: (t: string) => get<MeterstandData>(`/api/meterstand?t=${encodeURIComponent(t)}`),
  history: (days: number, res: number) => get<HistoryResponse>(`/api/history?days=${days}&res=${res}`),
  jaarnotas: () => get<JaarnotaSet>('/api/jaarnotas'),
  maanden: () => get<MaandData>('/api/maanden'),
  leveranciers: () => get<import('../model/suppliers').SupplierData>('/api/leveranciers'),
  weatherHourly: (from: number) => get<HourlyWeather>(`/api/weather?from=${from}`),
  meterDagen: () => get<MeterDagen>('/api/meterstanden'),
  dagen: () => get<{ dagen: DagMeting[] }>('/api/dagen'),
  aanbiedingen: () => get<{ aanbiedingen: Aanbieding[] }>('/api/aanbiedingen'),
  apparaten: () => get<ApparatenData>('/api/apparaten'),
  saveApparaten: async (apparaten: import('../model/appliances').Appliance[]) => {
    const res = await fetch('/api/apparaten', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apparaten }) });
    if (!res.ok) throw new Error(`apparaten opslaan: ${res.status}`);
    return (await res.json()) as ApparatenData;
  },
  adax: () => get<AdaxData>('/api/adax'),
  droger: () => get<DryerData>('/api/droger'),
  batterij: () => get<BatteryData>('/api/batterij'),
  meterControle: () => get<MeterCheckData>('/api/metercontrole'),
  adaxQuarters: () => get<AdaxQuartersData>('/api/adax/kwartieren'),
  adaxMinutes: (d: string) => get<AdaxMinutesData>(`/api/adax/minuten?d=${encodeURIComponent(d)}`),
  /** beursprijs per uur (begin in ms, €/kWh excl. BTW) vanaf een tijdstip in het verleden */
  priceHours: (from: number) => get<{ prices: Array<[number, number]> }>(`/api/prices/uren?from=${from}`),
  pricesToday: () => get<{ prices: Array<{ t: string; price: number }> }>('/api/prices/today'),
};

export type Api = typeof realApi;

/**
 * In de demo (build, ?demo, of geen eigen data gevonden; zie lib/mode.ts) komt alles uit src/demo; anders praat het
 * dashboard met de eigen server. In de demo-build valt realApi er bij het bouwen helemaal uit.
 */
export const api: Api = typeof __DEMO__ !== 'undefined' && __DEMO__ ? demoApi : isDemo() ? demoApi : realApi;

export function toYearData(p: PriceYear, w: WeatherYear): YearData {
  return {
    priceYear: p.year,
    epex: p.prices,
    weatherYear: w.year,
    pvPerKwp: w.pvPerKwp,
    tempC: w.tempC,
  };
}

/** Genormaliseerde momentopname van de P1-meter via Chargee. */
export interface LiveReading {
  ts: string;
  mode: 'live' | 'mock';
  device?: string;
  /** actueel vermogen in W */
  importW: number;
  exportW: number;
  phases?: Array<{ phase: string; importW: number; exportW: number; voltage?: number; currentA?: number }>;
  /** meterstanden in kWh */
  meter: { importT1: number; importT2: number; exportT1: number; exportT2: number };
  /** vandaag tot nu toe, kWh */
  today: { imp: number; exp: number; since?: string };
  error?: string;
}

/** Is er echt een meting? Zonder verbinding sinds de start stuurt de server alleen nullen met een foutmelding. */
export const hasReading = (r: LiveReading | null): r is LiveReading => !!r && r.meter.importT1 + r.meter.importT2 > 0;

export interface HistoryBucket {
  /** begin van het vak, ISO */
  t: string;
  /** kWh */
  imp: number;
  exp: number;
  /** waarvan in daltarief */
  impD: number;
  expD: number;
  /** hoogste vermogen in het vak (W) */
  pImpMax?: number;
  pExpMax?: number;
  /** (deels) geschat omdat de collector even niet draaide */
  gap?: boolean;
  /** hier werd (deels) niet gemeten; het uurtotaal komt van de tweede meter (Zonneplan) */
  fill?: boolean;
}

/** De meterstanden op één tijdstip; null als er toen niet is gemeten. DSMR: tarief 1 = dal, 2 = normaal. */
export interface MeterstandData {
  stand: {
    t: string;
    meter: LiveReading['meter'];
    /** het tijdstip viel in een gat: teruggerekend met de uurtotalen van de tweede meter */
    geschat: boolean;
  } | null;
}

export interface HistoryResponse {
  mode: 'live' | 'mock';
  /** vakgrootte in minuten */
  res: number;
  buckets: HistoryBucket[];
  /** begin van de opgeslagen meetreeks */
  first?: string;
  records: number;
}

/** Echte opwek van de omvormer via SolarEdge (alleen als de sleutel in .env staat). */
export interface SolarData {
  configured: boolean;
  /** eenmalige koppeling ontbreekt of is verlopen: deze link geeft toestemming */
  connectUrl?: string;
  error?: string;
  fetchedAt?: string;
  lastUpdate?: string;
  /** vermogen nu in W */
  nowW?: number;
  dayKwh?: number;
  days?: Array<{ d: string; kwh: number }>;
  months?: Array<{ m: string; kwh: number }>;
}

/** Alle dagopbrengsten van de omvormer (archief plus recent), kWh. */
export interface SolarDaysData {
  complete: boolean;
  through: string;
  days: Array<{ d: string; kwh: number }>;
}

/** Gemiddeld vermogen (W) per kwartier, 96 waarden per dag (jjjj-mm-dd), de laatste weken. */
export interface SolarQuartersData {
  through: string;
  days: Record<string, number[]>;
}

export interface Jaarnota {
  label: string;
  notanummer: string;
  notadatum: string;
  bron?: string;
  periode: { van: string; tot: string };
  /** kWh volgens de meterstanden */
  levering: { normaal: number; dal: number };
  teruglevering: { normaal: number; dal: number };
  nettoTeruglevering: number;
  /** opbrengst zonnepanelen volgens de omvormer, kWh (staat niet op de nota, optioneel zelf invullen) */
  opwekOmvormer?: number;
  tarieven: {
    /** kaal leveringstarief excl. BTW, null als het niet van de nota af te lezen is */
    leveringNormaalExcl: number | null;
    leveringDalExcl: number | null;
    terugleververgoeding: number;
    terugleverkostenPerKwh: number;
    vasteLeveringskostenPerDagExcl: number;
    netbeheerPerDagExcl: number;
    verminderingPerDagExcl: number;
  };
  /** bedragen incl. BTW zoals op de nota */
  bedragen: {
    stroomNaSaldering: number;
    energiebelasting: number;
    terugleverkosten: number;
    vasteLeveringskosten: number;
    netbeheer: number;
    vermindering: number;
    totaal: number;
  };
  prognose?: { afnameKwh: number; terugleveringKwh: number; termijnbedrag: number };
  /** meterstanden aan het eind van de notaperiode (kWh) */
  meterstandenEind?: { leveringNormaal: number; leveringDal: number; terugleveringNormaal: number; terugleveringDal: number };
}

export interface JaarnotaSet {
  mock: boolean;
  leverancier: string;
  product?: string;
  netbeheerder?: string;
  aansluiting?: string;
  /** start daltarief op werkdagen (Enexis Brabant/Limburg: 21, elders meestal 23) */
  dalVanafUur?: number;
  locatie?: { plaats: string; lat: number; lon: number };
  installatie?: {
    hoofdaansluiting?: string;
    dak?: string;
    panelen: number;
    wpPerPaneel: number;
    /** 'zuid' | 'oost-west' */
    orientatie: string;
    hellingshoek: number;
  };
  contract?: {
    type: 'vast' | 'variabel' | 'dynamisch';
    /** eerste dag na het contract, ISO-datum */
    einddatum?: string;
    /** maandelijks termijnbedrag incl. BTW */
    termijnbedrag?: number;
  };
  opmerkingen?: string[];
  /** oud naar nieuw */
  notas: Jaarnota[];
  /** gefactureerde termijnbedragen per maand (incl. BTW) */
  termijnen?: Array<{ maand: string; bedrag: number; notanummer?: string }>;
}

/** Gemeten afname en teruglevering per maand (Mijn Greenchoice). */
export interface MaandData {
  bron?: string;
  maanden: Array<{ maand: string; afname: number; teruglevering: number; deel?: boolean }>;
}

/** De AEG-wasdroger: actuele status, droogbeurten en een schatting van het verbruik per beurt uit de P1-meter. */
export interface DryerData {
  configured: boolean;
  now: {
    /** tijdstip van de laatste meting (ms); stale = die is te oud om de status van nu te noemen */
    t: number;
    stale: boolean;
    connected: boolean;
    state: string | null;
    phase: string | null;
    door: string | null;
    program: string | null;
    running: boolean;
    remainingMin: number | null;
    since: number | null;
  } | null;
  /** geschat vermogen van de droger nu (W) uit P1, op welke fase; null = niets draait of nog geen betrouwbare schatting */
  live: { w: number; fase: number } | null;
  model: string | null;
  pnc: string | null;
  /** beurtenteller in de droger zelf (alle beurten ooit) */
  lifetime: number | null;
  /** eerste meting van het dashboard (ms): alles in cycles en unseen telt vanaf dan */
  since: number | null;
  error: string | null;
  cycles: Array<{
    start: number;
    end: number | null;
    program: string | null;
    /** geschat uit P1: fase, gemiddeld extra vermogen (W), kWh en hoe zeker; null = geen schatting mogelijk */
    fase: number | null;
    avgW: number | null;
    kwh: number | null;
    q: 'goed' | 'ruw' | null;
  }>;
  /** beurten die de teller telde maar die we niet zagen draaien */
  unseen: Array<{ t: number; n: number }>;
}

/** De Indevolt-thuisbatterij, uitgelezen via de lokale API. */
export interface BatteryData {
  /** false: geen INDEVOLT_HOST ingesteld; de pagina toont dan een verzonnen voorbeeld */
  configured: boolean;
  error: string | null;
  /** eerste meting (ms) */
  since: number | null;
  now: {
    t: number;
    stale: boolean;
    /** lading in % */
    soc: number | null;
    /** vermogen aan het stopcontact (W): plus = laden, min = leveren aan het huis */
    w: number | null;
    mode: string | null;
    capKwh: number | null;
    /** ondergrens van de lading in % */
    minSoc: number | null;
    tempC: number | null;
    /** conditie van de accu in % */
    soh: number | null;
    cycles: number | null;
    /** ziet de batterij zijn eigen P1- of CT-meter? */
    meterOk: boolean | null;
  } | null;
  /** per kwartier vanaf gisteren 00:00; w = gemiddeld vermogen (W, plus = laden), price = beursprijs excl. BTW (€/kWh), tot het eind van vandaag */
  quarters: { from: number; soc: Array<number | null>; w: Array<number | null>; price: Array<number | null> };
  /** geladen en geleverd per dag (kWh), oud naar nieuw; de laatste is vandaag */
  days: Array<{ d: string; inKwh: number; outKwh: number }>;
  /** rendement per vermogen en stand-by over de laatste 30 dagen; null = nog niets gemeten */
  meting: BatteryMeting | null;
}

export interface BatteryMeting {
  /** dagen met metingen in dit overzicht */
  days: number;
  /** per vermogensklasse (W aan het stopcontact; to = null: geen bovengrens) de energie in kWh, aan het stopcontact (Ac) en in de accu (Dc) */
  classes: Array<{ from: number; to: number | null; inAc: number; inDc: number; outAc: number; outDc: number }>;
  /** gemiddeld verbruik in rust (W), uit het net en uit de accu; null = nog niet te zeggen */
  standby: { hours: number; netW: number | null; accuW: number | null };
}

/** De tweede P1-meter (Zonneplan Connect) naast de Sparky. */
export interface MeterCheckData {
  /** false: nog niet ingelogd met npm run zonneplan:login */
  configured: boolean;
  error: string | null;
  lastFetch: number | null;
  /** eerste meting van de Connect (ms) */
  since: number | null;
  /** per dag, oud naar nieuw, over de uren die beide meters kennen (kWh): s = Sparky, z = Zonneplan */
  days: Array<{ d: string; hours: number; sImp: number; sExp: number; zImp: number; zExp: number }>;
  /** per uur (begin in ms, kWh); de Sparky is null als we de meterstand rond dat uur niet precies genoeg kennen */
  hours: Array<{ t: number; zImp: number; zExp: number; sImp: number | null; sExp: number | null }>;
}

/** Verbruik per Adax-radiator (ruimte), per dag in Wh. */
export interface AdaxData {
  configured: boolean;
  lastSync: string | null;
  error: string | null;
  rooms: Array<{ id: string; naam: string; uren: Array<[number, number]> }>;
  /** verbruik per klokuur (begin van het uur in ms, Wh) per ruimte, vanaf het moment dat dit wordt bijgehouden; het lopende uur is nog niet compleet */
  uur: Array<{ id: string; naam: string; punten: Array<[number, number]> }>;
}

/** Verbruik en kamertemperatuur van de Adax-radiatoren per kwartier, uit onze eigen metingen. */
export interface AdaxQuartersData {
  configured: boolean;
  /** begin van het eerste kwartier (ms, UTC); alle reeksen lopen per kwartier door tot en met het lopende kwartier */
  from: number;
  n: number;
  /** tijd van de laatste meting (ms), of null */
  lastSample: number | null;
  rooms: Array<{
    id: string;
    naam: string;
    /** Wh in dat kwartier; null = niet bekend */
    wh: Array<number | null>;
    /** per kwartier één teken: m = gemeten, g = afgeleid uit een meting eerder en later in hetzelfde uur, - = niet bekend */
    st: string;
    /** Wh in dat kwartier als schatting, alleen waar wh null is; los van de metingen */
    est: Array<number | null>;
    /** per kwartier één teken: d = schatting uit het dagtotaal van Adax, p = schatting uit het gebruikelijke dagverloop, - = geen schatting */
    es: string;
    /** gemiddelde kamertemperatuur en ingestelde temperatuur (°C) in dat kwartier, null = geen meting */
    temp: Array<number | null>;
    doel: Array<number | null>;
  }>;
}

/** Minuutverloop van de radiatoren op één lokale dag: de hoeveelheid van de Adax-teller, het moment van de P1-meter. */
export interface AdaxMinutesData {
  /** lokale dag (jjjj-mm-dd), begin van die dag (ms, UTC) en aantal minuten (1380, 1440 of 1500 bij zomer- of wintertijd) */
  d: string;
  from: number;
  n: number;
  rooms: Array<{
    id: string;
    naam: string;
    /** P1-fase (1 tot 3) waar de radiator het best bij past en de correlatie op kwartierniveau, null als dat niet te bepalen is */
    fase: number | null;
    r: number | null;
    /** is de timing van P1 gebruikt voor deze ruimte */
    timing: boolean;
    /** gemiddeld vermogen (W) per minuut; null = niet bekend */
    w: Array<number | null>;
    /** per minuut één teken: f = hoeveelheid Adax en moment P1, a = Adax gelijkmatig over het kwartier, e = geschat (kwartier zonder meting), p = alleen P1 (schatting), - = niet bekend */
    src: string;
  }>;
}

/** Uurweer: temperatuur (°C) en zonnestraling (W/m²). */
/** Verbruik per dag volgens de meterstanden van de leverancier (kWh, op hele kWh afgerond). */
export interface MeterDagen {
  from: string;
  through: string;
  days: Array<{
    d: string;
    afnameNormaal: number;
    afnameDal: number;
    terugNormaal: number;
    terugDal: number;
    /** opwek van de omvormer (kWh), als bekend */
    pv?: number;
    /** verbruik van het huis: opwek + afname - teruglevering, alleen als de opwek bekend is */
    verbruik?: number;
  }>;
}

export interface HourlyWeather {
  t: number[];
  tempC: number[];
  rad: number[];
}

/** De apparatenlijst: eigen bestand (data/apparaten.json) of het voorbeeld. */
export interface ApparatenData {
  bron: 'eigen' | 'voorbeeld';
  apparaten: import('../model/appliances').Appliance[];
}

/** Verbruik per dag volgens Greenchoice (kWh, afgerond op hele kWh). */
export interface DagMeting {
  datum: string;
  afnameNormaal: number;
  afnameDal: number;
  terugNormaal: number;
  terugDal: number;
}

/** Een persoonlijk aanbod van een leverancier, met de prijsopbouw zoals die erin staat (€ per jaar). */
export interface Aanbieding {
  id: string;
  leverancier: string;
  /** id van het contract in leveranciers.json waarmee we vergelijken */
  contractId: string;
  datum: string;
  bron: string;
  afnameKwh: number;
  terugKwh: number;
  regels: Record<'verbruik' | 'energiebelasting' | 'inkoopvergoeding' | 'vasteKosten' | 'netbeheer' | 'verminderingEB' | 'terugleververgoeding' | 'ebTeruggave' | 'zonnebonus', number>;
  jaarkosten: number;
  perMaand: number;
  perMaandSlim?: number;
  voorwaarden: string[];
  opmerking?: string;
}
