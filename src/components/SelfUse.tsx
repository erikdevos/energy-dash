import { useMemo } from 'react';
import { api, type MeterDagen } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';

/*
 * Wat doe je met je zonnestroom? Per maand: hoeveel van de opwek gebruik je zelf en hoeveel gaat het net op, met het
 * verbruik van het huis als streep erbij. Het verbruik komt uit opwek + afname - teruglevering (omvormer en meterstanden).
 * Alleen volle maanden, de laatste twaalf.
 */

interface Month {
  key: string;
  label: string;
  pv: number;
  afname: number;
  terug: number;
  zelf: number;
  verbruik: number;
}

const SUMMER = new Set(['04', '05', '06', '07', '08', '09']);

function months(meter: MeterDagen): Month[] {
  const acc = new Map<string, { pv: number; afname: number; terug: number; verbruik: number; n: number }>();
  for (const d of meter.days) {
    if (d.pv === undefined || d.verbruik === undefined) continue;
    const e = acc.get(d.d.slice(0, 7)) ?? { pv: 0, afname: 0, terug: 0, verbruik: 0, n: 0 };
    e.pv += d.pv;
    e.afname += d.afnameNormaal + d.afnameDal;
    e.terug += d.terugNormaal + d.terugDal;
    e.verbruik += d.verbruik;
    e.n += 1;
    acc.set(d.d.slice(0, 7), e);
  }
  const out: Month[] = [];
  for (const [key, e] of [...acc].sort(([a], [b]) => a.localeCompare(b))) {
    const [y, m] = key.split('-').map(Number);
    if (e.n < new Date(y, m, 0).getDate()) continue; // alleen volle maanden
    out.push({
      key,
      label: new Date(y, m - 1, 15).toLocaleDateString('nl-NL', { month: 'short' }),
      pv: e.pv,
      afname: e.afname,
      terug: e.terug,
      zelf: Math.max(0, e.pv - e.terug),
      verbruik: e.verbruik,
    });
  }
  return out.slice(-12);
}

const sum = (ms: Month[], f: (m: Month) => number) => ms.reduce((a, m) => a + f(m), 0);

export function SelfUse() {
  const { data } = usePoll(api.meterDagen, 30 * 60_000);
  const ms = useMemo(() => (data ? months(data) : []), [data]);
  if (ms.length < 12) return null;

  const pv = sum(ms, (m) => m.pv);
  const zelf = sum(ms, (m) => m.zelf);
  const terug = sum(ms, (m) => m.terug);
  const verbruik = sum(ms, (m) => m.verbruik);
  // bovengrens op maandbasis: elke maand hooguit je verbruik of je opwek
  const potential = sum(ms, (m) => Math.min(m.verbruik, m.pv));
  const summer = ms.filter((m) => SUMMER.has(m.key.slice(5)));
  const sPv = sum(summer, (m) => m.pv);
  const sZelf = sum(summer, (m) => m.zelf);
  const first = ms[0].key;
  const last = ms[ms.length - 1].key;
  const period = `${new Date(`${first}-15`).toLocaleDateString('nl-NL', { month: 'short', year: 'numeric' })} t/m ${new Date(`${last}-15`).toLocaleDateString('nl-NL', { month: 'short', year: 'numeric' })}`;

  return (
    <Card id="zelfverbruik" title="Wat doe je met je zonnestroom?" subtitle={`Laatste twaalf volle maanden, ${period}.`}>
      <div className="stat-grid">
        <div className="stat">
          <span className="k">Zelf gebruikt</span>
          <strong>{fmt.pct(zelf / pv)}</strong>
          <span className="hint">{fmt.int(Math.round(zelf))} van {fmt.int(Math.round(pv))} kWh</span>
        </div>
        <div className="stat">
          <span className="k">Het net op</span>
          <strong>{fmt.int(Math.round(terug))} kWh</strong>
          <span className="hint">{fmt.pct(terug / pv)} van je opwek</span>
        </div>
        <div className="stat">
          <span className="k">Uit eigen panelen</span>
          <strong>{fmt.pct(zelf / verbruik)}</strong>
          <span className="hint">van {fmt.int(Math.round(verbruik))} kWh verbruik</span>
        </div>
      </div>
      <StackedColumns
        ariaLabel="Opwek per maand: zelf gebruikt en teruggeleverd, met het verbruik van het huis als streep"
        categories={ms.map((m) => m.label)}
        categoryTitles={ms.map((m) => new Date(`${m.key}-15`).toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' }))}
        up={[
          { key: 'zelf', label: 'Zelf gebruikt', color: 'var(--series-3)' },
          { key: 'terug', label: 'Het net op', color: 'var(--series-4)' },
        ]}
        down={[]}
        values={{ zelf: ms.map((m) => Math.round(m.zelf)), terug: ms.map((m) => Math.round(m.terug)) }}
        markers={{ label: 'Verbruik van het huis', up: ms.map((m) => Math.round(m.verbruik)) }}
        format={(v) => `${fmt.int(Math.round(v))} kWh`}
        unit="kWh"
        height={210}
      />
      <p className="hint">
        Van april t/m september gebruik je maar {fmt.pct(sZelf / sPv)} van je opwek zelf; {fmt.int(Math.round(sPv - sZelf))} kWh gaat het net op. Vanaf 1 januari 2027 vervalt de saldering en levert zelf gebruiken meer op dan terugleveren. Zet de boiler, wasmachine, droger en vaatwasser dus zoveel mogelijk overdag aan.
        Het maximum ligt op maandbasis rond {fmt.pct(potential / pv)}; in de praktijk kom je lager uit, want 's avonds is er geen zon.
      </p>
    </Card>
  );
}
