import { useMemo, useState, type ReactNode } from 'react';
import { api, hasReading, type LiveReading, type MeterCheckData } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';
import '../styles/meters.css';

/*
 * Twee P1-meters aan dezelfde slimme meter: de Sparky (onze eigen metingen, live) en de Zonneplan Connect (uurcijfers van Zonneplan).
 * Dit controleert of wij niets missen en goed optellen. De slimme meter zelf controleert het niet: die lezen ze allebei uit.
 */

type Day = MeterCheckData['days'][number];
type Hour = MeterCheckData['hours'][number];

const HOUR = 3_600_000;
const TZ = 'Europe/Amsterdam';
const loadCheck = () => api.meterControle();
const dayOf = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hourOf = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });
const time = (t: number, seconds = false) => new Date(t).toLocaleTimeString('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
const moment = (t: number) => new Date(t).toLocaleString('nl-NL', { timeZone: TZ, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });
const span = (t: number) => `${hourOf.format(t)}:00 tot ${hourOf.format(t + HOUR)}:00`;
const kwh2 = (v: number) => `${v.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kWh`;
const signed = (v: number) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : ''}${kwh2(Math.abs(v))}`;
const watt = (w: number) => `${fmt.int(w)} W`;

/** Een dag wijkt af vanaf 3%, maar niet onder 0,2 kWh: rond de uurgrenzen schatten we de meterstand soms. */
const off = (a: number, b: number) => Math.abs(a - b) > Math.max(0.2, 0.03 * Math.max(a, b));
const dayOff = (d: Day) => off(d.sImp, d.zImp) || off(d.sExp, d.zExp);
/** Per uur is een paar honderdsten normaal, omdat de meters niet op dezelfde seconde worden uitgelezen. */
const HOUR_OFF = 0.15;
/** afname volgens de Sparky min die van Zonneplan; null als de Sparky dat uur niet kent */
const hourDiff = (h: Hour) => (h.sImp === null || h.sExp === null ? null : h.sImp - h.zImp);
const hourOff = (h: Hour) => h.sImp !== null && h.sExp !== null && (Math.abs(h.sImp - h.zImp) > HOUR_OFF || Math.abs(h.sExp - h.zExp) > HOUR_OFF);

interface MeterProps {
  name: string;
  about: string;
  status: { tone: 'live' | 'warn' | ''; text: string };
  value: string;
  valueLabel: string;
  rows: Array<[string, ReactNode]>;
}

function MeterCard({ name, about, status, value, valueLabel, rows }: MeterProps) {
  return (
    <Card title={name} subtitle={about} actions={<span className={`pill ${status.tone ? `pill-${status.tone}` : ''}`}>{status.text}</span>}>
      <p className="meter-now">
        <span className="meter-label">{valueLabel}</span>
        <strong>{value}</strong>
      </p>
      <dl className="meter-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

interface Props {
  live: { data: LiveReading | null; error: string | null };
}

export function MetersPage({ live }: Props) {
  const { data, error } = usePoll(loadCheck, 5 * 60_000);
  const now = useNow(10_000);
  const [picked, setPicked] = useState<string | null>(null);
  const days = useMemo(() => [...(data?.days ?? [])].reverse(), [data]);

  const r = hasReading(live.data) ? live.data : null;
  const hours = data?.hours ?? [];
  const last = hours[hours.length - 1];
  const known = hours.filter((h) => h.sImp !== null).length;
  const today = days.find((d) => d.d === dayOf.format(now) && d.hours > 0);
  // vandaag tellen we bij beide over dezelfde uren, anders loopt de Sparky altijd voor
  const until = today && last ? ` tot ${time(last.t + HOUR)}` : '';
  const net = r ? r.importW - r.exportW : 0;
  const sparkyOk = !!r && !live.error && !r.error && now - Date.parse(r.ts) < 2 * 60_000;
  const zonneplanOk = !!data?.configured && !data.error && !!last && now - (last.t + HOUR) < 3 * HOUR;

  const sparky = (
    <MeterCard
      name="Sparky"
      about="Live, via je eigen netwerk."
      status={!live.data && !live.error ? { tone: '', text: 'Laden' } : r?.mode === 'mock' ? { tone: 'warn', text: 'Voorbeelddata' } : sparkyOk ? { tone: 'live', text: 'Live' } : { tone: 'warn', text: r ? 'Geen verse meting' : 'Niet bereikbaar' }}
      valueLabel={net >= 0 ? 'Nu van het net' : 'Nu terug naar het net'}
      value={r ? watt(Math.abs(net)) : '-'}
      rows={[
        [`Afgenomen vandaag${until}`, today ? kwh2(today.sImp) : '-'],
        [`Teruggeleverd vandaag${until}`, today ? kwh2(today.sExp) : '-'],
        ['Laatste meting', r ? time(Date.parse(r.ts), true) : '-'],
        ['Uren precies gemeten', hours.length ? `${known} van ${hours.length}` : '-'],
      ]}
    />
  );
  const zonneplan = data?.configured ? (
    <MeterCard
      name="Zonneplan Connect"
      about="Uurcijfers, opgehaald bij Zonneplan."
      status={zonneplanOk ? { tone: 'live', text: 'Gekoppeld' } : { tone: 'warn', text: data.error ? 'Storing' : 'Geen vers uurcijfer' }}
      valueLabel={last ? `Laatste uur, ${span(last.t)}` : 'Laatste uur'}
      value={last ? kwh2(last.zImp) : '-'}
      rows={[
        [`Afgenomen vandaag${until}`, today ? kwh2(today.zImp) : '-'],
        [`Teruggeleverd vandaag${until}`, today ? kwh2(today.zExp) : '-'],
        ['Laatst opgehaald', data.lastFetch ? time(data.lastFetch) : '-'],
        ['Meet sinds', data.since ? moment(data.since) : '-'],
      ]}
    />
  ) : (
    <Card title="Zonneplan Connect" subtitle={data ? 'Nog niet gekoppeld.' : undefined}>
      {data ? (
        <p>
          Draai eenmalig <code>npm run zonneplan:login</code> in een terminal, in de map van het dashboard. Je logt in met de code die Zonneplan je mailt. Het dashboard leest daarna alleen uurcijfers terug.
        </p>
      ) : (
        <p className="hint">{error ? `De gegevens konden niet worden geladen: ${error}` : 'Laden...'}</p>
      )}
    </Card>
  );

  return (
    <>
      {sparky}
      {zonneplan}
      {data?.configured && (days.length ? <Differences data={data} days={days} picked={picked} onPick={setPicked} /> : <Card title="Verschillen" className="span-2"><p>{data.error ?? 'Er zijn nog geen volledige uren om te vergelijken. Het eerste uur verschijnt ruim een uur na de eerste meting.'}</p></Card>)}
      {r && <Readings r={r} />}
    </>
  );
}

function Differences({ data, days, picked, onPick }: { data: MeterCheckData; days: Day[]; picked: string | null; onPick: (d: string) => void }) {
  const total = days.reduce((s, d) => ({ hours: s.hours + d.hours, sImp: s.sImp + d.sImp, zImp: s.zImp + d.zImp, sExp: s.sExp + d.sExp, zExp: s.zExp + d.zExp }), { hours: 0, sImp: 0, zImp: 0, sExp: 0, zExp: 0 });
  const wrongDays = days.filter(dayOff);
  const wrongHours = data.hours.filter(hourOff);
  const compared = data.hours.filter((h) => h.sImp !== null);
  const missing = data.hours.length - compared.length;
  const worst = compared.reduce<Hour | null>((a, h) => (!a || Math.abs(hourDiff(h)!) > Math.abs(hourDiff(a)!) ? h : a), null);
  const day = days.find((d) => d.d === picked) ?? days[0];
  const rows = data.hours.filter((h) => dayOf.format(h.t) === day.d);
  const labels = rows.map((h) => String(Number(hourOf.format(h.t))));
  const only = (k: 'zImp' | 'zExp') => rows.map((h) => (h.sImp === null ? h[k] : 0));
  const wh = rows.map((h) => Math.round((hourDiff(h) ?? 0) * 1000));
  const bad = wrongDays.length > 0 || wrongHours.length > 0;

  return (
    <>
      <Card title="Komen de meters overeen?" subtitle="Ze lezen dezelfde slimme meter uit, dus de cijfers horen gelijk te zijn." className="span-2">
        <p className={`check-verdict ${bad ? 'is-off' : 'is-ok'}`}>
          <strong>
            {total.hours === 0
              ? 'Er zijn nog geen uren die beide meters kennen.'
              : wrongDays.length
                ? `Op ${wrongDays.length} ${wrongDays.length === 1 ? 'dag' : 'dagen'} wijken ze af.`
                : wrongHours.length
                  ? `De dagen kloppen, maar ${wrongHours.length} ${wrongHours.length === 1 ? 'uur valt' : 'uren vallen'} op.`
                  : 'Ja, de meters komen overeen.'}
          </strong>
          {wrongHours.length > 0 && ` Opvallende uren: ${wrongHours.slice(-3).map((h) => `${dayName(dayOf.format(h.t))} ${span(h.t)}`).join(', ')}${wrongHours.length > 3 ? ` en nog ${wrongHours.length - 3}` : ''}.`}
        </p>
        <div className="stat-grid">
          <div className="stat">
            <span className="stat-label">Verschil in afname</span>
            <span className="stat-value">{signed(total.sImp - total.zImp)}</span>
            <span className="stat-note">
              op {fmt.kwh(total.zImp)}, over {total.hours} uur
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">Verschil in teruglevering</span>
            <span className="stat-value">{signed(total.sExp - total.zExp)}</span>
            <span className="stat-note">op {fmt.kwh(total.zExp)}</span>
          </div>
          {worst && (
            <div className="stat">
              <span className="stat-label">Grootste verschil in een uur</span>
              <span className="stat-value">{signed(hourDiff(worst)!)}</span>
              <span className="stat-note">
                {dayName(dayOf.format(worst.t))}, {span(worst.t)}
              </span>
            </div>
          )}
          <div className="stat">
            <span className="stat-label">Uren niet precies gemeten</span>
            <span className="stat-value">{missing}</span>
            <span className="stat-note">van {data.hours.length} bij de Sparky; Zonneplan vult ze aan</span>
          </div>
        </div>
        <p className="hint">
          Een plus betekent dat de Sparky meer telde dan Zonneplan. We noemen het een afwijking vanaf 3% en 0,2 kWh per dag, of {kwh2(HOUR_OFF)} per uur. Dit laat zien of het dashboard iets mist, niet of de slimme meter zelf goed meet.
          {data.error && ` ${data.error}`}
        </p>
      </Card>

      <Card title="Per dag" subtitle="Klik op een dag om hieronder de uren te zien." className="span-2">
        <div className="table-wrap">
          <table className="check-table">
            <thead>
              <tr>
                <th scope="col" rowSpan={2}>
                  Dag
                </th>
                <th scope="colgroup" colSpan={3}>
                  Afname
                </th>
                <th scope="colgroup" colSpan={3}>
                  Teruglevering
                </th>
                <th scope="col" rowSpan={2}>
                  Vergeleken
                </th>
                <th scope="col" rowSpan={2}>
                  Oordeel
                </th>
              </tr>
              <tr>
                <th scope="col">Sparky</th>
                <th scope="col">Zonneplan</th>
                <th scope="col">Verschil</th>
                <th scope="col">Sparky</th>
                <th scope="col">Zonneplan</th>
                <th scope="col">Verschil</th>
              </tr>
            </thead>
            <tbody>
              {days.slice(0, 14).map((d) => (
                <tr key={d.d} className={d.d === day.d ? 'is-picked' : ''}>
                  <th scope="row">
                    <button type="button" className="check-day" aria-pressed={d.d === day.d} onClick={() => onPick(d.d)}>
                      {dayName(d.d)}
                    </button>
                  </th>
                  {d.hours ? (
                    <>
                      <td>{kwh2(d.sImp)}</td>
                      <td>{kwh2(d.zImp)}</td>
                      <td className={off(d.sImp, d.zImp) ? 'is-off' : 'is-diff'}>{signed(d.sImp - d.zImp)}</td>
                      <td>{kwh2(d.sExp)}</td>
                      <td>{kwh2(d.zExp)}</td>
                      <td className={off(d.sExp, d.zExp) ? 'is-off' : 'is-diff'}>{signed(d.sExp - d.zExp)}</td>
                    </>
                  ) : (
                    <td colSpan={6}>te weinig metingen van de Sparky</td>
                  )}
                  <td>{d.hours} uur</td>
                  <td>{d.hours > 0 && <span className={`pill ${dayOff(d) ? 'pill-warn' : 'pill-live'}`}>{dayOff(d) ? '! Wijkt af' : '✓ Klopt'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title={`Per uur, ${dayName(day.d)}`} subtitle="De balk is de Sparky, het streepje is Zonneplan. Uren die de Sparky miste hebben een eigen kleur.">
        <StackedColumns
          ariaLabel={`Afname en teruglevering per uur op ${dayName(day.d)}, Sparky en Zonneplan`}
          categories={labels}
          categoryTitles={rows.map((h) => span(h.t))}
          up={[
            { key: 'imp', label: 'Afname (Sparky)', color: 'var(--series-1)' },
            { key: 'impZ', label: 'Afname, alleen Zonneplan', color: 'var(--series-2)' },
          ]}
          down={[
            { key: 'exp', label: 'Teruglevering (Sparky)', color: 'var(--series-3)' },
            { key: 'expZ', label: 'Teruglevering, alleen Zonneplan', color: 'var(--series-4)' },
          ]}
          values={{ imp: rows.map((h) => h.sImp ?? 0), impZ: only('zImp'), exp: rows.map((h) => h.sExp ?? 0), expZ: only('zExp') }}
          markers={{ label: 'Zonneplan', up: rows.map((h) => (h.sImp === null ? null : h.zImp)), down: rows.map((h) => (h.sImp === null || h.zExp < 0.001 ? null : h.zExp)) }}
          format={kwh2}
          height={220}
          tickEvery={3}
          unit="kWh"
        />
      </Card>

      <Card title={`Verschil per uur, ${dayName(day.d)}`} subtitle="Afname volgens de Sparky min die van Zonneplan, in wattuur (1.000 Wh is 1 kWh).">
        <StackedColumns
          ariaLabel={`Verschil in afname per uur op ${dayName(day.d)}, Sparky min Zonneplan`}
          categories={labels}
          categoryTitles={rows.map((h) => `${span(h.t)}${h.sImp === null ? ' (Sparky mat niet)' : hourOff(h) ? ' (valt op)' : ''}`)}
          up={[{ key: 'more', label: 'Sparky telde meer', color: 'var(--series-1)' }]}
          down={[{ key: 'less', label: 'Sparky telde minder', color: 'var(--series-2)' }]}
          values={{ more: wh.map((v) => Math.max(0, v)), less: wh.map((v) => Math.max(0, -v)) }}
          format={(v) => `${fmt.int(v)} Wh`}
          height={220}
          tickEvery={3}
          unit="Wh"
        />
        <p className="hint">
          {rows.some(hourOff) ? `Opvallend: ${rows.filter(hourOff).map((h) => span(h.t)).join(', ')}. ` : 'Geen opvallende uren op deze dag. '}
          Kleine verschillen die elkaar opheffen horen erbij: de meters worden niet op dezelfde seconde uitgelezen.
        </p>
      </Card>
    </>
  );
}

/** Wat alleen de Sparky doorgeeft: de meterstanden en de drie fasen. */
function Readings({ r }: { r: LiveReading }) {
  return (
    <>
      <Card title="Meterstanden" subtitle={`Van je slimme meter, uitgelezen door de Sparky op ${moment(Date.parse(r.ts))}. Handig om te vergelijken met het display in de meterkast.`}>
        <div className="table-wrap">
          <table className="check-table">
            <thead>
              <tr>
                <th scope="col">Tarief</th>
                <th scope="col">Afname</th>
                <th scope="col">Teruglevering</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Dal (T1)</th>
                <td>{fmt.int(r.meter.importT1)} kWh</td>
                <td>{fmt.int(r.meter.exportT1)} kWh</td>
              </tr>
              <tr>
                <th scope="row">Normaal (T2)</th>
                <td>{fmt.int(r.meter.importT2)} kWh</td>
                <td>{fmt.int(r.meter.exportT2)} kWh</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
      {r.phases && (
        <Card title="Per fase, nu" subtitle="Alleen de Sparky geeft dit door.">
          <div className="table-wrap">
            <table className="check-table">
              <thead>
                <tr>
                  <th scope="col">Fase</th>
                  <th scope="col">Afname</th>
                  <th scope="col">Teruglevering</th>
                  <th scope="col">Spanning</th>
                  <th scope="col">Stroom</th>
                </tr>
              </thead>
              <tbody>
                {r.phases.map((p) => (
                  <tr key={p.phase}>
                    <th scope="row">{p.phase}</th>
                    <td>{watt(p.importW)}</td>
                    <td>{watt(p.exportW)}</td>
                    <td>{p.voltage === undefined ? '-' : `${fmt.int(p.voltage)} V`}</td>
                    <td>{p.currentA === undefined ? '-' : `${fmt.int(p.currentA)} A`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
