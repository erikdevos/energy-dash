import { bump, clamp, gauss, mulberry32 } from './util';

/*
 * Verzonnen maar realistisch Nederlands weer, zonopbrengst en day-ahead-prijzen, in dezelfde vorm als de echte API's:
 * een jaar van 8760 uren (UTC-index, geen schrikkeldag). Niets hiervan is gemeten of van een echte bron.
 */

export const HOURS = 8760;
const DAY_MS = 86_400_000;
const rad = Math.PI / 180;

export interface Sky {
  /** temperatuur per uur, °C */
  tempC: Float64Array;
  /** aandeel van de zonnestraling bij een heldere hemel (0 = dicht, 1 = onbewolkt) */
  clear: Float64Array;
  /** sinus van de zonshoogte (voor het midden van Nederland), 0 als de zon onder is */
  sinAlt: Float64Array;
}

/** Uur-index (0-8759) van een tijdstip in een jaar zonder 29 februari. De demo gebruikt één vast "weerjaar". */
export function hourIndex(ts: number): number {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  let doy = Math.floor((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / DAY_MS);
  if (leap && d.getUTCMonth() === 1 && d.getUTCDate() === 29) doy = 58;
  else if (leap && d.getUTCMonth() >= 2) doy -= 1;
  return doy * 24 + d.getUTCHours();
}

/** Zonnestraling op een horizontaal vlak (W/m², gemiddeld over het uur) bij dit weer. */
export function ghiAt(sky: Sky, idx: number): number {
  const s = sky.sinAlt[idx];
  return s > 0.02 ? sky.clear[idx] * 1098 * s * Math.exp(-0.059 / s) : 0;
}

function geometry(idx: number, lat: number, lon: number) {
  const n = Math.floor(idx / 24) + 1;
  const hUtc = (idx % 24) + 0.5;
  const decl = 23.45 * rad * Math.sin(2 * Math.PI * ((284 + n) / 365));
  const b = (2 * Math.PI * (n - 81)) / 364;
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // minuten
  const solarTime = hUtc + lon / 15 + eot / 60;
  const omega = 15 * rad * (solarTime - 12);
  const phi = lat * rad;
  const sinAlt = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(omega);
  return { decl, omega, phi, sinAlt };
}

/** Eén weerjaar. Zelfde seed, zelfde jaar. */
export function makeSky(seed: number): Sky {
  const rnd = mulberry32(seed);
  const tempC = new Float64Array(HOURS);
  const clear = new Float64Array(HOURS);
  const sinAlt = new Float64Array(HOURS);
  let arT = 0;
  let arK = 0;
  let arH = 0;
  for (let d = 0; d < 365; d++) {
    arT = 0.8 * arT + 2.1 * gauss(rnd);
    arK = 0.55 * arK + 0.18 * gauss(rnd);
    const season = -Math.cos((2 * Math.PI * (d - 20)) / 365); // -1 midwinter, +1 hoogzomer
    const tMean = 11.3 + 7.2 * season + arT;
    const kDay = clamp(0.475 + 0.16 * season + arK, 0.06, 0.97);
    const amp = (1.4 + 4.6 * kDay) * (0.7 + 0.45 * (season + 1) * 0.5);
    for (let h = 0; h < 24; h++) {
      const i = d * 24 + h;
      arH = 0.7 * arH + 0.09 * gauss(rnd);
      clear[i] = clamp(kDay + arH, 0.03, 1);
      tempC[i] = tMean + amp * Math.sin((2 * Math.PI * (h + 1 - 9)) / 24) + 0.4 * gauss(rnd);
      sinAlt[i] = Math.max(0, geometry(i, 52.1, 5.1).sinAlt);
    }
  }
  return { tempC, clear, sinAlt };
}

/**
 * Opbrengst van 1 kWp per uur (kWh) voor een dak: hellingshoek in graden, oriëntatie 'zuid', 'oost-west' of een
 * hoek vanaf zuid (oost negatief). Zelfde opbouw als het echte model: instraling op het vlak, celtemperatuur, 14% systeemverlies.
 */
export function pvPerKwp(sky: Sky, lat: number, lon: number, tiltDeg: number, orientation: string): Float64Array {
  const azimuths = orientation === 'oost-west' ? [-90, 90] : [orientation === 'zuid' || !Number.isFinite(Number(orientation)) ? 0 : Number(orientation)];
  const out = new Float64Array(HOURS);
  const beta = tiltDeg * rad;
  for (let i = 0; i < HOURS; i++) {
    const g = geometry(i, lat, lon);
    if (g.sinAlt <= 0.02) continue;
    const c = sky.clear[i];
    const ghi = c * 1098 * g.sinAlt * Math.exp(-0.059 / g.sinAlt);
    const df = 0.12 + 0.88 * (1 - c) ** 1.6;
    const dhi = ghi * df;
    const beamH = ghi - dhi;
    const cosAlt = Math.sqrt(1 - g.sinAlt * g.sinAlt);
    const cosAz = clamp((g.sinAlt * Math.sin(g.phi) - Math.sin(g.decl)) / (cosAlt * Math.cos(g.phi)), -1, 1);
    const azSun = (g.omega >= 0 ? 1 : -1) * Math.acos(cosAz);
    let sum = 0;
    for (const az of azimuths) {
      const cosInc = g.sinAlt * Math.cos(beta) + cosAlt * Math.sin(beta) * Math.cos(azSun - az * rad);
      const beam = (beamH / Math.max(g.sinAlt, 0.1)) * Math.max(0, cosInc);
      const poa = beam + (dhi * (1 + Math.cos(beta))) / 2 + (ghi * 0.2 * (1 - Math.cos(beta))) / 2;
      const cell = sky.tempC[i] + poa * 0.03;
      sum += (poa / 1000) * Math.max(0, 1 - 0.0044 * (cell - 25)) * 0.86;
    }
    out[i] = Math.round((sum / azimuths.length) * 1e4) / 1e4;
  }
  return out;
}

/** Gemiddeld EPEX-niveau per jaar (EUR/kWh excl. BTW). Verzonnen, grofweg in de orde van grootte van de jaren zelf. */
const LEVEL: Record<number, number> = { 2020: 0.04, 2021: 0.095, 2022: 0.31, 2023: 0.098, 2024: 0.082, 2025: 0.09, 2026: 0.094 };

/**
 * Uurprijzen (EUR/kWh excl. BTW): seizoen, een langzaam zwervend gasniveau, windrijke en windstille dagen,
 * een ochtend- en avondpiek, en overdag een dal als de zon schijnt (in de zomer in het weekend soms negatief).
 */
export function makePrices(year: number, sky: Sky): number[] {
  const rnd = mulberry32(year * 104729 + 17);
  const level = LEVEL[year] ?? 0.09;
  const out = new Array<number>(HOURS);
  const jan1 = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  let gas = 0;
  let wind = 0;
  let noise = 0;
  for (let d = 0; d < 365; d++) {
    gas = 0.985 * gas + 0.045 * gauss(rnd);
    wind = 0.65 * wind + 0.76 * gauss(rnd);
    const season = Math.cos((2 * Math.PI * (d - 10)) / 365); // +1 midwinter
    const dayBase = (level / 0.93) * (1 + 0.2 * season) * Math.exp(gas) * Math.exp(-0.16 * wind);
    const weekend = (jan1 + d) % 7 === 0 || (jan1 + d) % 7 === 6;
    for (let h = 0; h < 24; h++) {
      const i = d * 24 + h;
      const hl = (h + 1.5) % 24; // lokale tijd, grofweg
      noise = 0.8 * noise + 0.1 * gauss(rnd);
      const sun = sky.sinAlt[i] * sky.clear[i];
      let m = 1 + 0.3 * bump(hl, 8, 1.4) + 0.55 * bump(hl, 19, 1.9) - 0.22 * bump(hl, 3.5, 2.5) - 1.15 * sun;
      if (weekend) m -= 0.1 + 0.35 * sun;
      let p = dayBase * (m + noise);
      if (rnd() < 0.0015) p *= 2.6; // incidentele piek
      out[i] = Math.round(clamp(p, -0.45, 1.2) * 1e5) / 1e5;
    }
  }
  // het jaargemiddelde ligt vast op het niveau van het jaar, zodat de random walk het jaar niet duurder of goedkoper maakt
  const mean = out.reduce((a, b) => a + b, 0) / HOURS;
  const k = level / mean;
  return out.map((p) => Math.round(clamp(p * k, -0.45, 1.2) * 1e5) / 1e5);
}
