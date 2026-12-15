import { useCallback } from 'react';
import { api } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { StepLines } from './charts/StepLines';
import { fmt } from './charts/scale';
import { Rich } from './Rich';

interface Props {
  /** dynamisch: opslag per kWh incl. BTW */
  opslag: number;
  /** energiebelasting per kWh incl. BTW */
  eb: number;
  /** je huidige vaste prijs (incl. EB) ter vergelijking */
  vastNormaal: number;
  vastDal: number;
}

const hourLabel = (d: Date) => d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

/** Goedkoopste aaneengesloten blok van n uur binnen een lijst uren. */
function cheapestBlock(hours: Array<{ t: Date; p: number }>, n: number) {
  let best: { start: Date; end: Date; avg: number } | null = null;
  for (let i = 0; i + n <= hours.length; i++) {
    const avg = hours.slice(i, i + n).reduce((a, h) => a + h.p, 0) / n;
    if (!best || avg < best.avg) best = { start: hours[i].t, end: new Date(hours[i + n - 1].t.getTime() + 3_600_000), avg };
  }
  return best;
}

export function PricesToday({ opslag, eb, vastNormaal, vastDal }: Props) {
  const fetcher = useCallback(() => api.pricesToday(), []);
  const { data, error } = usePoll(fetcher, 15 * 60_000);
  const now = useNow(60_000);
  const hours = (data?.prices ?? []).map((x) => ({ t: new Date(x.t), p: x.price * 1.21 + opslag + eb }));
  const dayKey = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  const todayKey = dayKey(new Date(now));
  const tomorrow = hours.filter((h) => dayKey(h.t) > todayKey);
  const nowHour = hours.find((h) => h.t.getTime() <= now && now < h.t.getTime() + 3_600_000);
  // vooruitkijken: de komende 24 uur, niet de kalenderdag (anders is 's avonds het meeste al voorbij)
  const ahead = hours.filter((h) => h.t.getTime() + 3_600_000 > now && h.t.getTime() < now + 24 * 3_600_000);
  const cheapest = cheapestBlock(ahead, 3);
  const priciest = ahead.length ? ahead.reduce((a, b) => (b.p > a.p ? b : a)) : null;
  const dayWord = (d: Date) => (dayKey(d) > todayKey ? 'morgen' : 'vandaag');

  const labels = hours.map((h) =>
    h.t.toLocaleString('nl-NL', { weekday: 'short', hour: '2-digit', timeZone: 'Europe/Amsterdam' }).replace(',', ''),
  );
  const titles = hours.map((h) => `${h.t.toLocaleDateString('nl-NL', { weekday: 'long', timeZone: 'Europe/Amsterdam' })} ${hourLabel(h.t)}`);

  return (
    <Card
      title="Stroomprijs vandaag en morgen"
      subtitle={`Wat je per kWh zou betalen met een dynamisch contract (beursprijs + opslag + belasting).${tomorrow.length ? '' : ' Morgen verschijnt rond 13 uur.'}`}
      className="span-2"
    >
      {error && <p className="error-line">Prijzen ophalen lukt niet: {error}</p>}
      <div className="price-facts">
        {nowHour && (
          <div className="stat">
            <span className="stat-label">Nu</span>
            <span className="stat-value">{fmt.perKwh(nowHour.p)}</span>
            <Rich as="span" className="stat-note">jouw vaste prijs: {fmt.perKwh(vastNormaal)} normaal, {fmt.perKwh(vastDal)} dal</Rich>
          </div>
        )}
        {cheapest && (
          <div className="stat">
            <span className="stat-label">Goedkoopste 3 uur, komende 24 uur</span>
            <span className="stat-value">
              {dayWord(cheapest.start)} {hourLabel(cheapest.start)}-{hourLabel(cheapest.end)}
            </span>
            <Rich as="span" className="stat-note">gemiddeld {fmt.perKwh(cheapest.avg)}</Rich>
          </div>
        )}
        {priciest && (
          <div className="stat">
            <span className="stat-label">Duurste uur, komende 24 uur</span>
            <span className="stat-value">
              {dayWord(priciest.t)} {hourLabel(priciest.t)}
            </span>
            <Rich as="span" className="stat-note">{fmt.perKwh(priciest.p)}</Rich>
          </div>
        )}
      </div>
      {hours.length > 0 && (
        <StepLines
          ariaLabel="Uurprijs vandaag en morgen bij een dynamisch contract"
          categories={labels}
          categoryTitles={titles}
          series={[{ key: 'p', label: 'Dynamische prijs', color: 'var(--series-1)', values: hours.map((h) => h.p) }]}
          format={fmt.perKwh}
          tickFormat={(v) => `€${fmt.one(v)}`}
          tickEvery={6}
          height={180}
        />
      )}
      <Rich as="p" className="hint">
        Met je huidige vaste contract en saldering maakt het tijdstip voor je rekening (nog) niet uit. Vanaf 2027 wel: was, droog
        en vaat dan bij voorkeur in de goedkope uren en als je panelen leveren.
      </Rich>
    </Card>
  );
}
