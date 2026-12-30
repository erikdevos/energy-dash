import { useCallback, useState } from 'react';
import { api, hasReading, type HistoryBucket, type HistoryResponse, type LiveReading } from '../lib/api';
import { bucketCost, contractAt, dayKeyNL, type UsageContracts } from '../lib/usageCost';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { Segmented } from './controls';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';
import { FLOW_SERIES } from './charts/series';
import { Rich } from './Rich';

// Onder 1 kW is het gedetailleerder om in watt te tonen (300 W), daarboven in kW (1,4 kW).
const kw = (w: number) => (Math.abs(w) < 1000 ? `${fmt.int(w)} W` : `${fmt.one(w / 1000)} kW`);

/** Periode van de meetgrafiek: aantal dagen terug en vakgrootte in minuten (15 = kwartier, 60 = uur, 1440 = dag). */
const RANGES = {
  '6u': { days: 0.25, res: 15, tick: 4, label: 'per kwartier' },
  '24u': { days: 1, res: 15, tick: 16, label: 'per kwartier' },
  '48u': { days: 2, res: 60, tick: 6, label: 'per uur' },
  '30d': { days: 30, res: 1440, tick: 5, label: 'per dag' },
} as const;
type Range = keyof typeof RANGES;

/** Een balk in de meetgrafiek; de kosten zijn null zolang de prijs van een van de uren niet bekend is. */
interface Bar extends HistoryBucket {
  cost: { imp: number; exp: number } | null;
}

/** Uren optellen tot dagen, voor de kosten per dag. */
function perDay(hours: Bar[], from: string): Bar[] {
  const days = new Map<string, Bar>();
  for (const h of hours) {
    const key = dayKeyNL(Date.parse(h.t));
    if (key < from) continue;
    const d = days.get(key);
    if (!d) {
      days.set(key, { ...h });
      continue;
    }
    d.imp += h.imp;
    d.exp += h.exp;
    d.impD += h.impD;
    d.expD += h.expD;
    d.cost = d.cost && h.cost ? { imp: d.cost.imp + h.cost.imp, exp: d.cost.exp + h.cost.exp } : null;
    d.pImpMax = Math.max(d.pImpMax ?? 0, h.pImpMax ?? 0);
    if (h.gap) d.gap = true;
  }
  return [...days.values()];
}

function summarize(bars: Bar[]) {
  const sum = { imp: 0, exp: 0, kwh: 0, missing: 0 };
  for (const b of bars) {
    if (!b.cost) {
      sum.missing++;
      continue;
    }
    sum.imp += b.cost.imp;
    sum.exp += b.cost.exp;
    sum.kwh += b.imp;
  }
  return sum;
}

const COST_SERIES = {
  imp: { ...FLOW_SERIES.imp, label: 'Betaald voor afname' },
  exp: { ...FLOW_SERIES.exp, label: 'Teruglevering' },
};

/** Dal: werkdagen vanaf `vanaf` uur tot 07:00 en het hele weekend (zelfde regel als het model, simulate.ts). */
function isDalAt(d: Date, vanaf: number): boolean {
  const local = new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Amsterdam' }));
  const dow = local.getDay();
  return dow === 0 || dow === 6 || local.getHours() >= vanaf || local.getHours() < 7;
}

/** Het huidige tarief en wanneer het wisselt, voor het vaste contract (tot 1 januari 2027). */
function tariffNow(now: Date, vanaf: number): { dal: boolean; until: string } | null {
  if (now.getTime() >= Date.UTC(2027, 0, 1)) return null;
  const dal = isDalAt(now, vanaf);
  const top = new Date(Math.ceil(now.getTime() / 3_600_000) * 3_600_000);
  for (let h = 0; h < 96; h++) {
    const t = new Date(top.getTime() + h * 3_600_000);
    if (isDalAt(t, vanaf) !== dal) {
      const sameDay = t.toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' }) === now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
      const time = t.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
      return { dal, until: sameDay ? time : `${t.toLocaleDateString('nl-NL', { weekday: 'long', timeZone: 'Europe/Amsterdam' })} ${time}` };
    }
  }
  return { dal, until: '' };
}

interface Props {
  live: { data: LiveReading | null; error: string | null };
  /** werkdagen: vanaf dit (lokale) uur geldt het daltarief */
  dalVanafUur: number;
  contracts: UsageContracts;
}

export function LivePanel({ live, dalVanafUur, contracts }: Props) {
  const [range, setRange] = useState<Range>('48u');
  const now = useNow(60_000);
  const [unit, setUnit] = useState<'kwh' | 'eur'>('kwh');
  const { days, res } = RANGES[range];
  // Kosten rekenen we per uur uit, ook als de grafiek dagen toont.
  const fetchRes = unit === 'eur' ? Math.min(res, 60) : res;
  const fetchHistory = useCallback(() => api.history(days, fetchRes), [days, fetchRes]);
  const hist = usePoll<HistoryResponse>(fetchHistory, 60_000);
  const r = hasReading(live.data) ? live.data : null;
  const net = r ? r.importW - r.exportW : 0;
  const daily = res === 1440;
  const raw = hist.data?.res === fetchRes ? hist.data.buckets : [];
  const dynamic = (t: string) => contractAt(contracts, Date.parse(t)).contract.type === 'dynamisch';
  const firstDyn = unit === 'eur' ? raw.find((b) => dynamic(b.t)) : undefined;
  const spotFrom = firstDyn ? Math.floor(Date.parse(firstDyn.t) / 86_400_000) * 86_400_000 : null;
  const fetchSpot = useCallback(() => (spotFrom === null ? Promise.resolve({ prices: [] }) : api.priceHours(spotFrom)), [spotFrom]);
  const spotData = usePoll(fetchSpot, 15 * 60_000);
  const spot = new Map(spotData.data?.prices ?? []);
  const costed = raw.map((b): Bar => {
    const t = Date.parse(b.t);
    return { ...b, cost: unit === 'eur' ? bucketCost(b, contractAt(contracts, t), spot.get(Math.floor(t / 3_600_000) * 3_600_000)) : null };
  });
  const buckets = daily && unit === 'eur' ? perDay(costed, dayKeyNL(now - (days - 1) * 86_400_000)) : costed;
  const eur = unit === 'eur' ? summarize(buckets) : null;
  const labels = buckets.map((h) =>
    daily
      ? new Date(h.t).toLocaleDateString('nl-NL', { day: 'numeric', timeZone: 'Europe/Amsterdam' })
      : new Date(h.t).toLocaleTimeString('nl-NL', { hour: '2-digit', ...(res < 60 ? { minute: '2-digit' } : {}), timeZone: 'Europe/Amsterdam' }),
  );
  const titles = buckets.map(
    (h) =>
      new Date(h.t).toLocaleString('nl-NL', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        ...(daily ? {} : { hour: '2-digit', minute: '2-digit' }),
        timeZone: 'Europe/Amsterdam',
      }) + (h.gap ? ' (deels geschat)' : h.fill && !daily ? ' (aangevuld met Zonneplan)' : ''),
  );
  const first = hist.data?.first ? new Date(hist.data.first) : null;
  // begin van elke nieuwe dag in de meetgrafiek (alleen bij kwartier- en uurvakken)
  const dayStarts = daily
    ? []
    : buckets.flatMap((h, index) => {
        const t = new Date(h.t);
        const hm = t.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Amsterdam' });
        return hm === '00:00' && index > 0 ? [{ index, label: t.toLocaleDateString('nl-NL', { weekday: 'short', timeZone: 'Europe/Amsterdam' }) }] : [];
      });

  const mode = r?.mode ?? hist.data?.mode;
  const tariff = r && mode === 'live' ? tariffNow(new Date(r.ts), dalVanafUur) : null;
  const sinceToday = r?.today.since ? new Date(r.today.since) : null;
  const todayLabel =
    sinceToday && sinceToday.getHours() * 60 + sinceToday.getMinutes() > 30
      ? `sinds ${sinceToday.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}`
      : 'vandaag';
  // Concreet advies op basis van wat de meter nu ziet.
  const topPhase = r?.phases?.reduce((a, b) => (b.importW > a.importW ? b : a));
  const advice = !r
    ? null
    : r.exportW > 1000
      ? { tone: 'good', text: `Je levert nu ${kw(r.exportW)} terug. Goed moment voor de wasmachine, droger of vaatwasser: die gebruiken 1 tot 2 kW.` }
      : r.importW > 1800
        ? {
            tone: 'bad',
            text: `Je neemt nu ${kw(r.importW)} af${topPhase && topPhase.importW > 1500 ? `, vooral op ${topPhase.phase} (${kw(topPhase.importW)})` : ''}. Waarschijnlijk staat een radiator of de boiler aan.`,
          }
        : { tone: 'info', text: `Rustig verbruik: ${kw(r.importW)} van het net${r.exportW > 0 ? `, ${kw(r.exportW)} terug` : ''}.` };

  return (
    <Card
      title="Nu in huis"
      subtitle={
        <>
          {mode === 'mock' ? (
            <span className="pill pill-warn">Mock-data</span>
          ) : mode === 'live' ? (
            <span className="pill pill-live">Live</span>
          ) : null}{' '}
          {r?.device ?? 'Chargee Sparky'}
          {r && ` · ${new Date(r.ts).toLocaleTimeString('nl-NL')}`}
          {tariff && (
            <>
              {' '}
              <span className={`pill ${tariff.dal ? 'pill-live' : ''}`}>
                {tariff.dal ? 'Daltarief' : 'Normaal tarief'}
                {tariff.until && ` tot ${tariff.until}`}
              </span>
            </>
          )}
        </>
      }
    >
      {(live.error || live.data?.error) && <p className="error-line">Geen verbinding met de meter. {r ? `Laatste meting: ${new Date(r.ts).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.` : 'Dit kan als je computer niet op je thuisnetwerk zit.'}</p>}
      {advice && <p className={`advice tone-${advice.tone}`}>{advice.text}</p>}
      <div className="live-grid">
        <div className="live-now">
          <span className="live-label">{net >= 0 ? 'Je neemt nu af' : 'Je levert nu terug'}</span>
          <span className="live-value">{r ? kw(Math.abs(net)) : '...'}</span>
          {r?.phases && (
            <div className="phase-bars" aria-label="Vermogen per fase">
              {r.phases.map((p) => {
                const w = p.importW - p.exportW;
                const scale = Math.max(1000, ...(r.phases ?? []).map((x) => Math.abs(x.importW - x.exportW)));
                return (
                  <div key={p.phase} className="phase-bar">
                    <span className="phase-name">{p.phase}</span>
                    <span className="phase-track">
                      <span className={`phase-fill ${w < 0 ? 'back' : ''}`} style={{ width: `${Math.min(100, (Math.abs(w) / scale) * 100)}%` }} />
                    </span>
                    <strong className="phase-w">{fmt.int(w)} W</strong>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="live-today">
          <div>
            <span className="k">Afgenomen {todayLabel}</span>
            <span className="v">{r ? fmt.kwh(r.today.imp) : '-'}</span>
          </div>
          <div>
            <span className="k">Teruggeleverd {todayLabel}</span>
            <span className="v">{r ? fmt.kwh(r.today.exp) : '-'}</span>
          </div>
        </div>
      </div>
      <div className="history-head">
        <h3 className="mini-title">{unit === 'eur' ? 'Kosten' : 'Gemeten'} {RANGES[range].label}</h3>
        <Segmented
          value={unit}
          options={[
            { value: 'kwh', label: 'kWh' },
            { value: 'eur', label: 'Euro' },
          ]}
          onChange={setUnit}
        />
        <Segmented
          value={range}
          options={[
            { value: '6u', label: '6 uur' },
            { value: '24u', label: '24 uur' },
            { value: '48u', label: '48 uur' },
            { value: '30d', label: '30 dagen' },
          ]}
          onChange={setRange}
        />
      </div>
      {buckets.length > 0 ? (
        <StackedColumns
          ariaLabel={`${unit === 'eur' ? 'Kosten van afname en opbrengst van teruglevering' : 'Gemeten afname en teruglevering'} ${RANGES[range].label}`}
          categories={labels}
          categoryTitles={titles}
          up={[unit === 'eur' ? COST_SERIES.imp : FLOW_SERIES.imp]}
          down={[unit === 'eur' ? COST_SERIES.exp : FLOW_SERIES.exp]}
          values={
            unit === 'eur'
              ? // bij negatieve prijzen draait het om: afname levert op, terugleveren kost geld
                { imp: buckets.map((h) => Math.max(0, h.cost?.imp ?? 0) + Math.max(0, -(h.cost?.exp ?? 0))), exp: buckets.map((h) => Math.max(0, h.cost?.exp ?? 0) + Math.max(0, -(h.cost?.imp ?? 0))) }
              : { imp: buckets.map((h) => h.imp), exp: buckets.map((h) => h.exp) }
          }
          format={unit === 'eur' ? fmt.eur2 : (v) => `${fmt.one(v)} kWh`}
          tickEvery={RANGES[range].tick}
          height={170}
          unit={unit === 'eur' ? '€' : 'kWh'}
          dayStarts={dayStarts}
          extraRows={(i) => {
            const b = buckets[i];
            if (unit === 'eur') {
              if (!b.cost) return [{ label: 'prijs nog niet bekend', value: '-', strong: false }];
              return [
                { label: 'afname', value: `${b.imp.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kWh`, strong: false },
                ...(b.imp > 0.005 ? [{ label: 'prijs per kWh', value: fmt.perKwh(b.cost.imp / b.imp), strong: false }] : []),
              ];
            }
            const rows = [{ label: 'waarvan afname in dal', value: `${fmt.one(b.impD)} kWh`, strong: false }];
            if (b.pImpMax) rows.push({ label: 'piek afname', value: `${fmt.one(b.pImpMax / 1000)} kW`, strong: false });
            return rows;
          }}
        />
      ) : (
        <Rich as="p" className="hint">Nog geen meetgegevens in deze periode.</Rich>
      )}
      {eur && (
        <Rich as="p" className="hint">
          {`Samen ${fmt.eur2(eur.imp)} voor ${fmt.kwh(eur.kwh)} afname${eur.kwh > 0 ? `, gemiddeld ${fmt.perKwh(eur.imp / eur.kwh)} per kWh` : ''}. Teruglevering: ${fmt.eur2(eur.exp)}. Vaste kosten tellen niet mee. `}
          {buckets.some((b) => !dynamic(b.t)) && 'Je vaste contract rekent met je eigen tarief; terugleveren telt door de saldering even zwaar, min de terugleverkosten. '}
          {buckets.some((b) => dynamic(b.t)) && 'Je dynamische contract rekent met de beursprijs per uur, plus opslag en belasting. '}
          {eur.missing > 0 && `Van ${eur.missing} ${daily ? 'dagen' : 'balken'} is de prijs nog niet bekend.`}
        </Rich>
      )}
      {buckets.some((b) => b.fill) && !daily && (
        <Rich as="p" className="hint">Waar de Sparky niet mat, komt het uurtotaal van de Zonneplan-meter. {res < 60 ? 'De verdeling binnen zo\'n uur is een schatting.' : ''}</Rich>
      )}
      {first && (
        <Rich as="p" className="hint">
          {mode === 'live' && r ? `Meting loopt, laatste meting ${new Date(r.ts).toLocaleTimeString('nl-NL')}. ` : ''}
          Opgeslagen per kwartier sinds{' '}
          {first.toLocaleString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} in{' '}
          <code>data/{mode === 'mock' ? 'p1-mock' : 'p1'}/</code>, zolang de collector of het dashboard draait.
        </Rich>
      )}
    </Card>
  );
}
