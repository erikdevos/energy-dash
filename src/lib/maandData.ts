import { windowStart } from '../model/maandkosten';
import { api } from './api';
import { isDemo } from './mode';
import { dayKeyNL } from './usageCost';

const DAY = 86_400_000;
/** kalendermaanden waarover we de kosten narekenen */
export const MAANDEN = 12;

/** Metingen, weer en uurprijzen voor de kosten per maand en per seizoen, tot en met gisteren (vandaag is nog niet compleet). */
export async function loadMaandData() {
  const through = dayKeyNL(Date.now() - DAY);
  const from = Date.parse(windowStart(through, MAANDEN)) - DAY;
  const [meter, history, solar, solarQuarters, weather, prices] = await Promise.all([
    api.meterDagen(),
    // langer dan het venster: de seizoenen van eerdere jaren rusten na de laatste meterstand ook op de P1-meter
    api.history(800, 60),
    api.solarDays(),
    api.solarQuarters(),
    api.weatherHourly(from),
    api.priceHours(from),
  ]);
  // zonder gekoppelde meter zijn de P1-gegevens een voorbeeld; die horen niet bij je eigen meterstanden
  const hours = history.mode === 'live' || isDemo() ? history.buckets : [];
  return { meter, hours, solar: solar.days, solarQuarters, weather, prices: prices.prices, through };
}
