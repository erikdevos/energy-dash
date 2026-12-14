import { HOURS, type Calendar } from './calendar';
import type { Boiler, Timing } from './types';

/*
 * Synthetische verbruiksprofielen voor een all-electric huishouden.
 * Vormen zijn aannames (geïnspireerd op standaard huishoudprofielen), geen meetdata.
 * Zodra er Chargee-historie is, kunnen deze vormen daarop worden gekalibreerd.
 */

const WEEKDAY = [
  0.55, 0.48, 0.45, 0.44, 0.44, 0.48, 0.7, 0.95, 0.9, 0.8, 0.75, 0.78, 0.85, 0.8, 0.75, 0.78, 0.9, 1.25, 1.55, 1.5,
  1.35, 1.2, 0.98, 0.72,
];
const WEEKEND = [
  0.6, 0.52, 0.47, 0.45, 0.44, 0.45, 0.5, 0.65, 0.9, 1.05, 1.1, 1.1, 1.15, 1.05, 0.95, 0.95, 1.0, 1.3, 1.55, 1.45,
  1.3, 1.2, 1.0, 0.75,
];
/** meer verlichting en binnenleven in de winter */
const SEASON = [1.18, 1.12, 1.03, 0.95, 0.9, 0.86, 0.86, 0.9, 0.95, 1.03, 1.12, 1.18];

const WINDOWS: Record<Exclude<Timing, 'naGebruik'>, [number, number]> = {
  nacht: [1, 4],
  zon: [11, 15],
  avond: [19, 22],
};

function normalize(arr: Float64Array, annualKwh: number): Float64Array {
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  const f = sum > 0 ? annualKwh / sum : 0;
  for (let i = 0; i < arr.length; i++) arr[i] *= f;
  return arr;
}

const isWeekend = (dow: number) => dow === 0 || dow === 6;
const inWindow = (h: number, [a, b]: [number, number]) => h >= a && h < b;

/** Overdag even groot (8-18 uur), 's nachts een derde daarvan: het patroon van mensen die veel thuis zijn. */
const daytime = (h: number) => (h >= 8 && h < 18 ? 1 : 0.35);

export function basisProfile(cal: Calendar, annualKwh: number, overdag = 0): Float64Array {
  const out = new Float64Array(HOURS);
  const day = new Float64Array(HOURS);
  for (let i = 0; i < HOURS; i++) {
    const shape = isWeekend(cal.dow[i]) ? WEEKEND : WEEKDAY;
    out[i] = shape[cal.hour[i]] * SEASON[cal.month[i]];
    day[i] = daytime(cal.hour[i]) * SEASON[cal.month[i]];
  }
  normalize(out, 1);
  if (overdag <= 0) return normalize(out, annualKwh);
  normalize(day, 1);
  for (let i = 0; i < HOURS; i++) out[i] = (1 - overdag) * out[i] + overdag * day[i];
  return normalize(out, annualKwh);
}

/** Wasmachine, droger, vaatwasser: standaard 's avonds (weekend overdag), deels verschuifbaar naar zonuren. */
export function flexProfile(cal: Calendar, annualKwh: number, shareToSun: number): Float64Array {
  const fixed = new Float64Array(HOURS);
  const sun = new Float64Array(HOURS);
  for (let i = 0; i < HOURS; i++) {
    const h = cal.hour[i];
    fixed[i] = isWeekend(cal.dow[i]) ? (inWindow(h, [10, 14]) ? 1 : 0) : inWindow(h, [19, 22]) ? 1 : 0;
    sun[i] = inWindow(h, WINDOWS.zon) ? 1 : 0;
  }
  normalize(fixed, annualKwh * (1 - shareToSun));
  normalize(sun, annualKwh * shareToSun);
  for (let i = 0; i < HOURS; i++) fixed[i] += sun[i];
  return fixed;
}

/*
 * Verwarming. De elektrische radiatoren hebben een thermostaat: overdag (7-23 uur) springen ze aan onder
 * 19,5 °C en 's nachts onder 17,5 °C (vrijstaande bungalow: ze slaan snel aan en staan bij kou bijna 24 uur). Zon, mensen en apparaten leveren
 * gratis zo'n 3 °C. De woning reageert traag: we rekenen met het gemiddelde van de laatste 6 uur buiten.
 *
 * De warmtevraag is afgestemd op je huidige thermostaatgedrag (REFERENTIE). Zet je de thermostaat anders,
 * dan schaalt de vraag mee met de graaduren: een graad hoger kost dus echt meer.
 */
export const THERMOSTAAT_REFERENTIE = { dag: 19.5, nacht: 17.5 };
/** gratis warmte uit mensen en apparaten (°C), dag en nacht */
const FREE_GAINS = 1.5;
/**
 * Extra gratis warmte door zon door de ramen (°C per kWh/kWp per uur zonopbrengst). De woonkamer staat op het zuiden:
 * op een zonnige dag werkt de zon van ca. 9 tot 18 uur het huis gratis op, op een donkere dag moet er direct gestookt worden.
 * De zonopbrengst van de panelen dient als maat voor de instraling, gemiddeld over 2 uur omdat de woning traag reageert.
 */
const SOLAR_GAIN = 25;
/** aandeel van de zonnewarmte dat direct werkt; de rest wordt opgeslagen in muren en vloer */
const DIRECT_SHARE = 0.4;
/** per uur blijft dit deel van de opgeslagen warmte over (tijdconstante ca. 8 uur) */
const STORAGE_DECAY = Math.exp(-1 / 8);

function rawDemand(cal: Calendar, tempC: ArrayLike<number>, dag: number, nacht: number, pv?: ArrayLike<number>): Float64Array {
  const out = new Float64Array(HOURS);
  let sum = 0;
  let stored = 0;
  const win = 6;
  for (let i = 0; i < HOURS; i++) {
    sum += tempC[i];
    if (i >= win) sum -= tempC[i - win];
    const avg = sum / Math.min(i + 1, win);
    const h = cal.hour[i];
    const setpoint = h >= 7 && h < 23 ? dag : nacht;
    // direct zonlicht, plus warmte die de woning opslaat en 's avonds en 's nachts weer afgeeft
    if (pv) stored = stored * STORAGE_DECAY + (pv[i] ?? 0) * (1 - STORAGE_DECAY);
    const sun = pv ? DIRECT_SHARE * (((pv[i] ?? 0) + (pv[i - 1] ?? 0)) / 2) + (1 - DIRECT_SHARE) * stored : 0;
    out[i] = Math.max(0, setpoint - FREE_GAINS - SOLAR_GAIN * sun - avg);
  }
  return out;
}

/**
 * Warmtevraag per uur (kWh warmte). `annualKwh` geldt bij de referentiethermostaat; met een andere
 * thermostaat schaalt het totaal mee met de verhouding van de graaduren.
 */
export function heatDemandProfile(
  cal: Calendar,
  tempC: ArrayLike<number>,
  annualKwh: number,
  thermostaat: { dag: number; nacht: number } = THERMOSTAAT_REFERENTIE,
  pv?: ArrayLike<number>,
): Float64Array {
  const ref = rawDemand(cal, tempC, THERMOSTAAT_REFERENTIE.dag, THERMOSTAAT_REFERENTIE.nacht, pv);
  let refSum = 0;
  for (let i = 0; i < HOURS; i++) refSum += ref[i];
  const same = thermostaat.dag === THERMOSTAAT_REFERENTIE.dag && thermostaat.nacht === THERMOSTAAT_REFERENTIE.nacht;
  const out = same ? ref : rawDemand(cal, tempC, thermostaat.dag, thermostaat.nacht, pv);
  const f = refSum > 0 ? annualKwh / refSum : 0;
  for (let i = 0; i < HOURS; i++) out[i] *= f;
  return out;
}

export interface PelletSettings {
  aan: boolean;
  /** brandt op dagen waarop het gemiddeld kouder is dan dit (°C) */
  onderTemp: number;
  /** deel van de warmtevraag dat hij overneemt zolang hij brandt (1 = radiatoren staan uit) */
  aandeel: number;
  /** ook overdag op werkdagen thuis; anders alleen 's ochtends (7-9) en vanaf 16 uur */
  overdagWerkdagen: boolean;
}

/**
 * Pelletkachel: brandt op koude dagen van 8 tot 23 uur (met 'overdag ook op werkdagen' uit: werkdagen 7-9 en 16-23 uur),
 * nooit 's nachts. Zolang hij brandt, neemt hij (een deel van) de warmtevraag over van de radiatoren.
 */
export function pelletProfile(cal: Calendar, tempC: ArrayLike<number>, demand: Float64Array, pellet: PelletSettings): Float64Array {
  const out = new Float64Array(HOURS);
  if (!pellet.aan) return out;
  // Daggemiddelde temperatuur bepaalt of de kachel die dag aan gaat.
  const days = cal.dayStart.length;
  const mean = new Float64Array(days);
  const count = new Float64Array(days);
  for (let i = 0; i < HOURS; i++) {
    mean[cal.day[i]] += tempC[i];
    count[cal.day[i]] += 1;
  }
  for (let d = 0; d < days; d++) mean[d] /= Math.max(1, count[d]);
  for (let i = 0; i < HOURS; i++) {
    if (mean[cal.day[i]] >= pellet.onderTemp) continue;
    const h = cal.hour[i];
    const weekend = cal.dow[i] === 0 || cal.dow[i] === 6;
    const home = weekend || pellet.overdagWerkdagen ? h >= 8 && h < 23 : (h >= 7 && h < 9) || (h >= 16 && h < 23);
    if (home) out[i] = demand[i] * pellet.aandeel;
  }
  return out;
}

/** Ongeveer 4,8 kWh warmte per kg pellets, kachelrendement ~88% (gangbare waarden, aanname). */
export const PELLET_KWH_PER_KG = 4.8 * 0.88;

/** Relatief rendement van een lucht-lucht warmtepomp: ca. 2,5% lager per graad kouder (vereenvoudigd). */
function copShape(tempC: number): number {
  return Math.min(1.5, Math.max(0.4, 1 + 0.025 * (tempC - 7)));
}

/**
 * Stroom voor verwarming: radiatoren 1 op 1, het airco-deel gedeeld door de COP van dat uur.
 * De COP volgt de buitentemperatuur, geschaald zodat het gemiddelde over het stookseizoen
 * (gewogen naar warmtevraag) gelijk is aan de opgegeven SCOP.
 */
export function heatingElectric(
  demand: Float64Array,
  tempC: ArrayLike<number>,
  aircoShare: number,
  scop: number,
  aircoKw = Infinity,
): Float64Array {
  const out = new Float64Array(HOURS);
  let heat = 0;
  let weighted = 0;
  for (let i = 0; i < HOURS; i++) {
    heat += demand[i];
    weighted += demand[i] / copShape(tempC[i]);
  }
  // scale zodat sum(demand) / sum(demand / cop) = scop
  const scale = heat > 0 ? (scop * weighted) / heat : scop;
  for (let i = 0; i < HOURS; i++) {
    const cop = scale * copShape(tempC[i]);
    // De airco levert zijn deel tot zijn maximale vermogen (kWh per uur = kW); de radiatoren doen de rest.
    const airco = Math.min(aircoShare * demand[i], aircoKw);
    out[i] = demand[i] - airco + (airco > 0 ? airco / cop : 0);
  }
  return out;
}

/** Koelen: alleen als het buiten warmer is dan 24 °C, tussen 10 en 23 uur. */
export function coolingProfile(cal: Calendar, tempC: ArrayLike<number>, annualKwh: number): Float64Array {
  const out = new Float64Array(HOURS);
  for (let i = 0; i < HOURS; i++) {
    const h = cal.hour[i];
    if (h >= 10 && h < 23) out[i] = Math.max(0, tempC[i] - 24);
  }
  return normalize(out, annualKwh);
}

/*
 * Warm water uit een elektrische boiler. Aannames: de huidige boiler is een elektrische boiler van 80 L (stand 1, 65 °C)
 * met een nullastverlies van 36 W (handleiding van de fabrikant): dat is 315 kWh per jaar stilstandsverlies, de rest van de
 * stroom is warm water. Een nieuwe boiler halveert dat verlies (aanname); een warmtepompboiler levert dezelfde warmte
 * met een COP van ca. 2,8.
 */
const DUO_STANDBY_KWH = 315;
const NEW_BOILER_STANDBY = 0.5;
const HEATPUMP_BOILER_COP = 2.8;

/** Stilstandsverlies van de huidige boiler per jaar; nooit meer dan het hele verbruik. */
function standbyOf(currentKwh: number, standbyKwh = DUO_STANDBY_KWH): number {
  return Math.min(Math.max(0, standbyKwh), currentKwh);
}

/** Stroom per jaar voor warm water bij een ander type boiler, uitgaande van het huidige verbruik. */
export function boilerKwh(currentKwh: number, boiler: Boiler, cop = HEATPUMP_BOILER_COP, standbyKwh?: number): number {
  const standby = standbyOf(currentKwh, standbyKwh);
  const use = currentKwh - standby;
  if (boiler === 'huidig') return currentKwh;
  if (boiler === 'nieuw') return use + standby * NEW_BOILER_STANDBY;
  return (use + standby * NEW_BOILER_STANDBY) / cop;
}

/**
 * Warm water per uur. Met een tijdklok (nacht, zon, avond) warmt de boiler alles in dat venster op.
 * Zonder klok ("na gebruik") warmt hij na het douchen 's ochtends en 's avonds op, en vult hij het
 * stilstandsverlies de hele dag door aan. Winter iets meer (kouder leidingwater).
 */
export function hotWaterProfile(cal: Calendar, currentKwh: number, timing: Timing, boiler: Boiler, cop = HEATPUMP_BOILER_COP, standbyKwh?: number): Float64Array {
  const annual = boilerKwh(currentKwh, boiler, cop, standbyKwh);
  const season = (i: number) => 1 + 0.12 * Math.cos((2 * Math.PI * (cal.day[i] - 15)) / 365);
  if (timing !== 'naGebruik') {
    const out = new Float64Array(HOURS);
    const win = WINDOWS[timing];
    for (let i = 0; i < HOURS; i++) if (inWindow(cal.hour[i], win)) out[i] = season(i);
    return normalize(out, annual);
  }
  const standbyNow = standbyOf(currentKwh, standbyKwh);
  const standbyAfter = boiler === 'huidig' ? standbyNow : standbyNow * NEW_BOILER_STANDBY;
  const standbyPart = Math.min(annual, boiler === 'warmtepomp' ? standbyAfter / cop : standbyAfter);
  const use = new Float64Array(HOURS);
  const standby = new Float64Array(HOURS).fill(1);
  for (let i = 0; i < HOURS; i++) {
    const h = cal.hour[i];
    // 55% na het ochtendgebruik (3 uur), 45% 's avonds (4 uur), per uur gelijk verdeeld
    if (inWindow(h, [7, 10])) use[i] = (0.55 / 3) * season(i);
    else if (inWindow(h, [19, 23])) use[i] = (0.45 / 4) * season(i);
  }
  normalize(use, annual - standbyPart);
  normalize(standby, standbyPart);
  for (let i = 0; i < HOURS; i++) use[i] += standby[i];
  return use;
}

