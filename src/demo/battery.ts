import type { BatteryData } from '../lib/api';
import { hourIndex } from './climate';
import { getWorld, quarter } from './household';
import { HOUR, QUARTER, addDays, dayKey, dayStart, local } from './util';

/*
 * Voorbeeld van een thuisbatterij, zolang er geen echte gekoppeld is: het verzonnen huishouden van de demo met een batterij van
 * 4 kWh op een gewoon stopcontact. Hij bewaart zonne-overschot; op dagen met weinig zon laadt hij in de goedkoopste uren en
 * levert hij in de dure. Dit draait alleen in de browser: er wordt niets bewaard en het raakt je eigen metingen niet.
 */

const CAP_KWH = 4;
const MAX_W = 800;
const MIN_SOC = 10;
/** 83% heen en terug, verdeeld over laden en ontladen */
const ONE_WAY = Math.sqrt(0.83);
const DAYS = 45;

export type ExampleSeason = 'nu' | 'zomer';

/** Het moment waarop het voorbeeld speelt: nu, of dezelfde kloktijd op de laatste 12 juli. */
export function exampleTime(season: ExampleSeason, now: number): number {
  if (season === 'nu') return now;
  const l = local(now);
  const at = (y: number) => dayStart(Date.UTC(y, 6, 12, 12)) + l.h * HOUR + l.min * 60_000;
  return at(l.y) <= now ? at(l.y) : at(l.y - 1);
}

/** Per uur van de dag: laden van het net, leveren, of niets. */
function dayPlan(start: number, end: number) {
  let surplus = 0;
  for (let t = start; t < end; t += QUARTER) {
    const x = quarter(t / QUARTER);
    surplus += Math.max(0, x.pvW - x.loadW) / 4000;
  }
  const hours: Array<{ t: number; p: number }> = [];
  for (let t = start; t < end; t += HOUR) hours.push({ t, p: getWorld().prices[hourIndex(t)] * 1.21 + 0.13 });
  const cheap = [...hours].sort((a, b) => a.p - b.p).slice(0, 5);
  const avg = cheap.reduce((s, h) => s + h.p, 0) / cheap.length;
  const sunny = surplus > 2.5;
  return {
    charge: new Set(sunny ? [] : cheap.map((h) => h.t)),
    deliver: new Set(hours.filter((h) => sunny || h.p > avg / 0.83 + 0.02).map((h) => h.t)),
  };
}

export function exampleBattery(now: number): BatteryData {
  const today = dayStart(now);
  const from = addDays(today, -1);
  const lastQ = Math.floor(now / QUARTER) * QUARTER;
  const n = (lastQ - from) / QUARTER + 1;
  const soc: Array<number | null> = new Array(n).fill(null);
  const w: Array<number | null> = new Array(n).fill(null);
  const price = Array.from({ length: (addDays(today, 1) - from) / QUARTER }, (_, i) => getWorld().prices[hourIndex(from + i * QUARTER)]);
  const days: BatteryData['days'] = [];
  let kwh = CAP_KWH * 0.5;
  let throughput = 0;
  let lastW = 0;

  for (let d = addDays(today, -DAYS); d <= today; d = addDays(d, 1)) {
    const end = addDays(d, 1);
    const plan = dayPlan(d, end);
    let inKwh = 0;
    let outKwh = 0;
    for (let t = d; t < end && t <= lastQ; t += QUARTER) {
      const x = quarter(t / QUARTER);
      const net = x.loadW - x.pvW;
      const hour = Math.floor(t / HOUR) * HOUR;
      let p = net < 0 ? Math.min(-net, MAX_W) : plan.charge.has(hour) ? MAX_W : plan.deliver.has(hour) ? -Math.min(net, MAX_W) : 0;
      // niet verder dan vol of de ondergrens
      if (p > 0) p = Math.min(p, ((CAP_KWH - kwh) / ONE_WAY) * 4000);
      if (p < 0) p = -Math.min(-p, Math.max(0, kwh - (CAP_KWH * MIN_SOC) / 100) * ONE_WAY * 4000);
      if (Math.abs(p) < 15) p = 0;
      const e = p / 4000;
      kwh += e > 0 ? e * ONE_WAY : e / ONE_WAY;
      if (e > 0) inKwh += e;
      else {
        outKwh -= e;
        throughput -= e;
      }
      lastW = Math.round(p);
      const i = (t - from) / QUARTER;
      if (i >= 0) {
        soc[i] = Math.round((kwh / CAP_KWH) * 100);
        w[i] = lastW;
      }
    }
    days.push({ d: dayKey(d), inKwh, outKwh });
  }

  return {
    configured: false,
    error: null,
    since: addDays(today, -DAYS),
    now: {
      t: now,
      stale: false,
      soc: Math.round((kwh / CAP_KWH) * 100),
      w: lastW,
      mode: 'Zelfverbruik',
      capKwh: CAP_KWH,
      minSoc: MIN_SOC,
      tempC: 18,
      soh: 100,
      cycles: Math.round(throughput / CAP_KWH),
      meterOk: true,
    },
    quarters: { from, soc, w, price },
    days,
  };
}
