import { useCallback, useState } from 'react';
import { api, type HistoryResponse, type LiveReading } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { Segmented } from './controls';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';
import { FLOW_SERIES } from './charts/series';
import { Rich } from './Rich';

const kw = (w: number) => `${fmt.one(w / 1000)} kW`;

/** Periode van de meetgrafiek: aantal dagen terug en vakgrootte in minuten (15 = kwartier, 60 = uur, 1440 = dag). */
const RANGES = {
  '6u': { days: 0.25, res: 15, tick: 4, label: 'per kwartier' },
  '24u': { days: 1, res: 15, tick: 16, label: 'per kwartier' },
  '48u': { days: 2, res: 60, tick: 6, label: 'per uur' },
  '30d': { days: 30, res: 1440, tick: 5, label: 'per dag' },
} as const;
type Range = keyof typeof RANGES;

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
  /** eindstanden van de laatste jaarnota, om het lopende notajaar te tonen */
  sinceNota?: {
    sinds: string;
    meter: { leveringNormaal: number; leveringDal: number; terugleveringNormaal: number; terugleveringDal: number };
  };
}

export function LivePanel({ live, sinceNota, dalVanafUur }: Props) {
  const [range, setRange] = useState<Range>('48u');
  const { days, res } = RANGES[range];
  const fetchHistory = useCallback(() => api.history(days, res), [days, res]);
  const hist = usePoll<HistoryResponse>(fetchHistory, 60_000);
  const r = live.data;
  const net = r ? r.importW - r.exportW : 0;
  const buckets = hist.data?.res === res ? hist.data.buckets : [];
  const daily = res === 1440;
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
      }) + (h.gap ? ' (deels geschat)' : ''),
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
  // DSMR in Nederland: tarief 1 = dal, tarief 2 = normaal. Alleen zinvol bij de echte meter.
  const since =
    r && mode === 'live' && sinceNota
      ? {
          imp: r.meter.importT1 - sinceNota.meter.leveringDal + r.meter.importT2 - sinceNota.meter.leveringNormaal,
          exp: r.meter.exportT1 - sinceNota.meter.terugleveringDal + r.meter.exportT2 - sinceNota.meter.terugleveringNormaal,
          label: new Date(sinceNota.sinds).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }),
        }
      : null;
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
      {(live.error || r?.error) && <p className="error-line">Geen verbinding met de meter: {live.error ?? r?.error}</p>}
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
          {since ? (
            <>
              <div>
                <span className="k">Afgenomen sinds jaarnota ({since.label})</span>
                <span className="v">{fmt.kwh(since.imp)}</span>
              </div>
              <div>
                <span className="k">Teruggeleverd sinds jaarnota</span>
                <span className="v">{fmt.kwh(since.exp)}</span>
              </div>
              <div>
                <span className="k">Netto tot nu toe</span>
                <span className="v">{since.exp >= since.imp ? `${fmt.kwh(since.exp - since.imp)} terug` : `${fmt.kwh(since.imp - since.exp)} afname`}</span>
              </div>
            </>
          ) : (
            <>
              <div>
                <span className="k">Meterstand afname (dal + normaal)</span>
                <span className="v small">{r ? fmt.kwh(r.meter.importT1 + r.meter.importT2) : '-'}</span>
              </div>
              <div>
                <span className="k">Meterstand teruglevering</span>
                <span className="v small">{r ? fmt.kwh(r.meter.exportT1 + r.meter.exportT2) : '-'}</span>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="history-head">
        <h3 className="mini-title">Gemeten {RANGES[range].label}</h3>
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
          ariaLabel={`Gemeten afname en teruglevering ${RANGES[range].label}`}
          categories={labels}
          categoryTitles={titles}
          up={[FLOW_SERIES.imp]}
          down={[FLOW_SERIES.exp]}
          values={{ imp: buckets.map((h) => h.imp), exp: buckets.map((h) => h.exp) }}
          format={(v) => `${fmt.one(v)} kWh`}
          tickEvery={RANGES[range].tick}
          height={170}
          unit="kWh"
          dayStarts={dayStarts}
          extraRows={(i) => {
            const b = buckets[i];
            const rows = [{ label: 'waarvan afname in dal', value: `${fmt.one(b.impD)} kWh`, strong: false }];
            if (b.pImpMax) rows.push({ label: 'piek afname', value: `${fmt.one(b.pImpMax / 1000)} kW`, strong: false });
            return rows;
          }}
        />
      ) : (
        <Rich as="p" className="hint">Nog geen meetgegevens in deze periode.</Rich>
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
