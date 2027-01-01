import { useCallback, useMemo } from 'react';
import { loadMaandData, MAANDEN } from '../lib/maandData';
import { usePoll } from '../lib/usePoll';
import { KEUZE } from '../model/defaults';
import { achterstand, maandKosten, type MaandKosten } from '../model/maandkosten';
import type { Scenario } from '../model/types';
import { Card } from './Card';
import { StackedColumns } from './charts/StackedColumns';
import { fmt } from './charts/scale';

const SHORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const FULL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const mi = (m: MaandKosten) => Number(m.key.slice(5)) - 1;
const naam = (m: MaandKosten) => `${FULL[mi(m)]} ${m.key.slice(0, 4)}`;

/** Wat elke maand kost bij het gekozen contract, op je eigen metingen en de echte uurprijzen, naast het voorschot. */
export function MaandKostenCard({ contract }: { contract: Scenario }) {
  const fetchAll = useCallback(() => loadMaandData(), []);
  const { data, error } = usePoll(fetchAll, 60 * 60_000);
  const months = useMemo(() => (data ? maandKosten({ ...data, contract, months: MAANDEN }) : null), [data, contract]);

  const title = 'Wat kost elke maand echt?';
  if (!months || months.length < 2) {
    return (
      <Card title={title} className="span-2">
        <p className="hint">{months ? 'Voor deze kaart zijn meterstanden per dag of metingen van de P1-meter nodig.' : error ? `Gegevens ophalen lukt niet: ${error}` : 'Gegevens ophalen…'}</p>
      </Card>
    );
  }

  const voorschot = KEUZE.voorschotPerMaand;
  const stand = achterstand(months, voorschot);
  const sum = (f: (m: MaandKosten) => number) => months.reduce((a, m) => a + f(m), 0);
  const total = sum((m) => m.totaal);
  const paid = sum((m) => (voorschot * m.days) / m.dim);
  const top = months.reduce((a, b) => (b.totaal > a.totaal ? b : a));
  const worst = stand.indexOf(Math.max(...stand));
  const last = months.length - 1;
  const known = sum((m) => m.gemeten * (m.imp + m.exp)) / Math.max(1, sum((m) => m.imp + m.exp));
  const dagen = sum((m) => m.days);
  const saldo = (v: number) => (v > 0 ? `${fmt.eur(v)} achter` : `${fmt.eur(-v)} vooruit`);
  const prijs = (eur: number, kwh: number) => (kwh >= 1 ? fmt.perKwh(eur / kwh) : '-');
  const ingang = KEUZE.ingang.slice(0, 7);
  const ingangNaam = `${FULL[Number(ingang.slice(5)) - 1]} ${ingang.slice(0, 4)}`;
  // wat er echt onder dit contract is verbruikt, los van de nagerekende maanden ervoor
  const echt = months.filter((m) => m.key >= ingang);
  const echtTotaal = echt.reduce((a, m) => a + m.totaal, 0);
  const echtVoorschot = echt.reduce((a, m) => a + (voorschot * m.days) / m.dim, 0);
  const echtDagen = echt.reduce((a, m) => a + m.days, 0);

  return (
    <Card
      title={title}
      className="span-2"
      subtitle={`Je gemeten stroom bij ${KEUZE.leverancier}, tegen de beursprijs van elk uur en zonder saldering.${months[0].key < ingang ? ` Maanden voor ${ingangNaam} zijn nagerekend alsof het contract al liep, met de tarieven van 2027.` : ''}`}
      table={
        <table className="data-table">
          <thead>
            <tr>
              <th>Maand</th>
              <th>Afname</th>
              <th>Per kWh</th>
              <th>Teruglevering</th>
              <th>Per kWh</th>
              <th>Kosten</th>
              <th>Stand na voorschot</th>
              <th>Uur gemeten</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m, i) => (
              <tr key={m.key}>
                <td>{naam(m)}{m.days < m.dim ? ` (${m.days} dagen)` : ''}</td>
                <td>{fmt.kwh(m.imp)}</td>
                <td>{prijs(m.afname, m.imp)}</td>
                <td>{fmt.kwh(m.exp)}</td>
                <td>{prijs(m.terug, m.exp)}</td>
                <td>{fmt.eurTerug(m.totaal)}</td>
                <td>{saldo(stand[i])}</td>
                <td>{fmt.pct(m.gemeten)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <p className={`advice tone-${echtTotaal - echtVoorschot > 1 ? 'bad' : 'info'}`}>
        {echtDagen > 0
          ? `Sinds ${ingangNaam}: ${echtTotaal < 0 ? `${fmt.eur(-echtTotaal)} terug` : fmt.eur(echtTotaal)} over ${echtDagen} ${echtDagen === 1 ? 'dag' : 'dagen'}, tegen ${fmt.eur(echtVoorschot)} aan voorschot.`
          : `Je contract loopt sinds ${ingangNaam}. De echte kosten verschijnen hier zodra de eerste hele dag is gemeten.`}
      </p>
      <div className="kpi-row">
        <div className="kpi">
          <span className="kpi-label">Samen</span>
          <span className="kpi-value">{fmt.eurTerug(total)}</span>
          <span className="kpi-sub">over {dagen} dagen, tegen {fmt.eur(paid)} aan voorschot.</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Duurste maand</span>
          <span className="kpi-value">{fmt.eur(top.totaal)}</span>
          <span className="kpi-sub">in {naam(top)}, {fmt.one(top.totaal / ((voorschot * top.days) / top.dim))} keer je voorschot.</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Grootste achterstand</span>
          <span className="kpi-value">{fmt.eur(Math.max(0, stand[worst]))}</span>
          <span className="kpi-sub">
            {stand[worst] <= 0 ? 'je loopt nooit achter op je voorschot.' : `eind ${naam(months[worst])}, als je in ${naam(months[0])} was begonnen.${worst !== last ? ` Aan het eind: ${saldo(stand[last])}.` : ''}`}
          </span>
        </div>
      </div>

      <StackedColumns
        ariaLabel={`Kosten per maand bij ${KEUZE.leverancier}, met je voorschot als streep`}
        categories={months.map((m) => SHORT[mi(m)])}
        categoryTitles={months.map((m) => `${naam(m)}${m.days < m.dim ? ` (${m.days} dagen)` : ''}`)}
        up={[{ key: 'kosten', label: 'Kosten', color: 'var(--series-1)' }]}
        down={[{ key: 'terug', label: 'Terug (je krijgt geld)', color: 'var(--series-4)' }]}
        values={{ kosten: months.map((m) => Math.max(0, m.totaal)), terug: months.map((m) => Math.max(0, -m.totaal)) }}
        height={240}
        format={(v) => fmt.eur(v)}
        markers={{ label: 'Je voorschot', up: months.map((m) => (voorschot * m.days) / m.dim) }}
        extraRows={(i) => [
          { label: `Afname ${fmt.kwh(months[i].imp)}`, value: fmt.eur(months[i].afname) },
          { label: `Teruglevering ${fmt.kwh(months[i].exp)}`, value: fmt.eur(-months[i].terug) },
          { label: 'Vaste kosten min vermindering', value: fmt.eur(months[i].vast) },
          { label: 'Stand na voorschot', value: saldo(stand[i]), strong: true },
        ]}
      />
      <p className="hint">
        De kWh per dag en de uurprijzen zijn gemeten.{' '}
        {known < 0.99 && `Van ${fmt.pct(known)} van de stroom weten we ook het uur; de rest is over de uren van die dag verdeeld, per tarief (normaal en dal), naar je gemiddelde dagverloop en de zon. `}
        Terugleveren bij negatieve prijzen kost hier geld. {KEUZE.leverancier} rekent per kwartier af en deze kaart per uur, dus je nota kan iets afwijken.
      </p>
    </Card>
  );
}
