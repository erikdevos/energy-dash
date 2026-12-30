import { useMemo, useState } from 'react';
import { api, type MeterCheckData } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';
import '../styles/metercheck.css';

/*
 * Twee P1-meters aan dezelfde slimme meter: de Sparky (onze eigen metingen) en de Zonneplan Connect (uurcijfers van Zonneplan).
 * Dit controleert of wij niets missen en goed optellen. De slimme meter zelf controleert het niet: die lezen ze allebei uit.
 */

const loadCheck = () => api.meterControle();
const dayOf = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
const hourOf = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', hourCycle: 'h23' });
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });
const kwh2 = (v: number) => `${v.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kWh`;
const signed = (v: number) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : ''}${kwh2(Math.abs(v))}`;

/** Een verschil valt op vanaf 3%, maar niet onder 0,2 kWh: rond de uurgrenzen schatten we de meterstand soms. */
const off = (a: number, b: number) => Math.abs(a - b) > Math.max(0.2, 0.03 * Math.max(a, b));
const dayOff = (d: MeterCheckData['days'][number]) => off(d.sImp, d.zImp) || off(d.sExp, d.zExp);

export function MeterCheckCard() {
  const { data, error } = usePoll(loadCheck, 5 * 60_000);
  const [picked, setPicked] = useState<string | null>(null);
  const days = useMemo(() => [...(data?.days ?? [])].reverse(), [data]);

  const title = 'Klopt de meting?';
  if (!data) return error ? <Card title={title}><p className="hint">De vergelijking kon niet worden geladen: {error}</p></Card> : null;
  if (!data.configured)
    return (
      <Card title={title} subtitle="Heb je ook een Zonneplan Connect op je P1-poort? Dan legt deze kaart hem naast de Sparky.">
        <p>
          Draai eenmalig <code>npm run zonneplan:login</code> in een terminal, in de map van het dashboard. Je logt in met de code die Zonneplan je mailt. Het dashboard leest daarna alleen uurcijfers terug.
        </p>
      </Card>
    );
  if (!days.length)
    return (
      <Card title={title} subtitle="De Zonneplan Connect is gekoppeld.">
        <p>{data.error ?? 'Er zijn nog geen volledige uren om te vergelijken. Het eerste uur verschijnt ruim een uur na de eerste meting.'}</p>
      </Card>
    );

  const total = days.reduce((s, d) => ({ hours: s.hours + d.hours, s: s.s + d.sImp + d.sExp, z: s.z + d.zImp + d.zExp }), { hours: 0, s: 0, z: 0 });
  const wrong = days.filter(dayOff);
  const day = days.find((d) => d.d === picked) ?? days[0];
  const rows = data.hours.filter((h) => dayOf.format(h.t) === day.d);
  const missing = data.hours.filter((h) => h.sImp === null).length;
  const only = (k: 'zImp' | 'zExp') => rows.map((h) => (h.sImp === null ? h[k] : 0));

  return (
    <Card title={title} subtitle="Je twee P1-meters naast elkaar: de Sparky en de Zonneplan Connect. Ze lezen dezelfde slimme meter uit, dus de cijfers horen gelijk te zijn.">
      {total.hours > 0 ? (
        <p className={`check-verdict ${wrong.length ? 'is-off' : 'is-ok'}`}>
          <strong>{wrong.length ? `Op ${wrong.length} ${wrong.length === 1 ? 'dag' : 'dagen'} wijken ze af.` : 'De meters komen overeen.'}</strong> Over {total.hours} uur mat de Sparky {fmt.kwh(total.s)} en Zonneplan{' '}
          {fmt.kwh(total.z)}, afname en teruglevering samen: {signed(total.s - total.z)} verschil.
        </p>
      ) : (
        <p className="check-verdict">Er zijn nog geen uren die beide meters kennen.</p>
      )}
      <div className="table-wrap">
        <table className="check-table">
          <thead>
            <tr>
              <th scope="col">Dag</th>
              <th scope="col">Afname Sparky</th>
              <th scope="col">Afname Zonneplan</th>
              <th scope="col">Terug Sparky</th>
              <th scope="col">Terug Zonneplan</th>
              <th scope="col">Vergeleken</th>
            </tr>
          </thead>
          <tbody>
            {days.slice(0, 7).map((d) => (
              <tr key={d.d} className={d.d === day.d ? 'is-picked' : ''}>
                <th scope="row">
                  <button type="button" className="check-day" aria-pressed={d.d === day.d} onClick={() => setPicked(d.d)}>
                    {dayName(d.d)}
                  </button>
                </th>
                {d.hours ? (
                  <>
                    <td>{kwh2(d.sImp)}</td>
                    <td className={off(d.sImp, d.zImp) ? 'is-off' : ''}>{kwh2(d.zImp)}</td>
                    <td>{kwh2(d.sExp)}</td>
                    <td className={off(d.sExp, d.zExp) ? 'is-off' : ''}>{kwh2(d.zExp)}</td>
                  </>
                ) : (
                  <td colSpan={4}>te weinig metingen van de Sparky</td>
                )}
                <td>
                  {d.hours} uur{d.hours > 0 && (dayOff(d) ? ' · wijkt af' : ' · klopt')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="check-sub">Per uur, {dayName(day.d)}</h3>
      <StackedColumns
        ariaLabel={`Afname en teruglevering per uur op ${dayName(day.d)}, Sparky en Zonneplan`}
        categories={rows.map((h) => String(Number(hourOf.format(h.t))))}
        categoryTitles={rows.map((h) => `${hourOf.format(h.t)}:00 tot ${hourOf.format(h.t + 3_600_000)}:00`)}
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
      <p className="hint">
        Het streepje is wat Zonneplan voor dat uur meldt.{' '}
        {missing > 0 && `In ${missing} van de ${data.hours.length} uren weten we de meterstand van de Sparky niet precies genoeg; daar staat alleen het cijfer van Zonneplan. Het dagtotaal klopt dan toch, want de meterstand loopt door. `}
        Dit controleert of het dashboard niets mist, niet of de slimme meter zelf goed meet.
        {data.lastFetch && ` Zonneplan is voor het laatst opgehaald om ${new Date(data.lastFetch).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}.`}
        {data.error && ` ${data.error}`}
      </p>
    </Card>
  );
}
