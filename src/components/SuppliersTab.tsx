import { KEUZE, priceLabel } from '../model/defaults';
import { useEffect, useState } from 'react';
import type { SupplierData, SupplierRow } from '../model/suppliers';
import { Card } from './Card';
import { Segmented } from './controls';
import { fmt } from './charts/scale';
import { MonthlyBill } from './MonthlyBill';
import { OfferCard } from './OfferCard';
import { api, type Aanbieding } from '../lib/api';
import type { YearData } from '../model/types';
import { Rich } from './Rich';

interface Props {
  data: SupplierData;
  /** ranglijst voor je huishouden zoals nu, en met de plannen die aan staan */
  nowRows: SupplierRow[];
  planRows: SupplierRow[];
  plansActive: boolean;
  /** je huidige leverancier, om te markeren */
  current: string;
  priceYear: number;
  year: YearData;
  termijnbedrag: number;
}

type Filter = 'alles' | 'vast' | 'dynamisch';

export function SuppliersTab({ data, nowRows, planRows, plansActive, current, priceYear, year, termijnbedrag }: Props) {
  const [household, setHousehold] = useState<'nu' | 'plannen'>(plansActive ? 'plannen' : 'nu');
  const [filter, setFilter] = useState<Filter>('alles');
  const [open, setOpen] = useState<string | null>(null);
  const [offers, setOffers] = useState<Aanbieding[]>([]);
  useEffect(() => {
    api
      .aanbiedingen()
      .then((r) => setOffers(r.aanbiedingen))
      .catch(() => setOffers([]));
  }, []);
  const all = household === 'plannen' ? planRows : nowRows;
  const rows = all.filter((r) => filter === 'alles' || r.contract.type === filter);
  const best = rows[0];
  const bestVast = all.find((r) => r.contract.type === 'vast');
  const bestDyn = all.find((r) => r.contract.type === 'dynamisch');
  const mine = all.find((r) => r.contract.leverancier === current && r.contract.type === 'vast');
  const max = Math.max(...rows.map((r) => r.total), 1);

  return (
    <>
      <section className="kpi-row span-2" aria-label="Beste keuzes">
        <div className="kpi">
          <span className="kpi-label">Goedkoopst voor jou in 2027</span>
          <span className="kpi-value good">{best ? best.contract.leverancier : '-'}</span>
          <Rich as="span" className="kpi-sub">
            {best && `${best.contract.naam}: ${fmt.eur(best.total)} per jaar, ${fmt.eur(best.total / 12)} per maand.`}
          </Rich>
        </div>
        <div className="kpi">
          <span className="kpi-label">Beste vaste contract</span>
          <span className="kpi-value">{bestVast ? bestVast.contract.leverancier : '-'}</span>
          <Rich as="span" className="kpi-sub">
            {bestVast && `${fmt.eur(bestVast.total)} per jaar${bestDyn ? `, ${fmt.eur(bestVast.total - bestDyn.total)} meer dan het beste dynamische` : ''}.`}
          </Rich>
        </div>
        <div className="kpi">
          <span className="kpi-label">Blijven bij {current} (vast)</span>
          <span className="kpi-value">{mine ? `${fmt.eur(mine.total)} per jaar` : '-'}</span>
          <Rich as="span" className="kpi-sub">{mine && best ? `${fmt.eur(mine.total - best.total)} per jaar duurder dan de goedkoopste optie.` : ''}</Rich>
        </div>
      </section>

      <Card
        title="Leveranciers voor 2027"
        subtitle="Verwachte stroomkosten per jaar zonder saldering, op jouw verbruik per uur. Klik een regel voor de opbouw."
        className="span-2"
        actions={
          <div className="supplier-filters">
            <Segmented
              value={household}
              options={[
                { value: 'nu', label: 'Zoals nu' },
                { value: 'plannen', label: 'Met plannen' },
              ]}
              onChange={setHousehold}
            />
            <Segmented
              value={filter}
              options={[
                { value: 'alles', label: 'Alles' },
                { value: 'vast', label: 'Vast' },
                { value: 'dynamisch', label: 'Dynamisch' },
              ]}
              onChange={setFilter}
            />
          </div>
        }
      >
        {household === 'plannen' && !plansActive && (
          <Rich as="p" className="hint">Er staan nog geen plannen aan. Zet ze aan op het Overzicht om het effect te zien.</Rich>
        )}
        <div className="supplier-list" role="list">
          {rows.map((r, i) => {
            const id = r.contract.id;
            const isMine = r.contract.leverancier === current && r.contract.type === 'vast';
            const isChosen = r.contract.leverancier === KEUZE.leverancier && r.contract.type === 'dynamisch';
            return (
              <div key={id} role="listitem" className={`supplier ${isMine || isChosen ? 'mine' : ''}`}>
                <button type="button" className="supplier-row" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                  <span className="supplier-rank">{i + 1}</span>
                  <span className="supplier-name">
                    <strong>{r.contract.leverancier}</strong>
                    <Rich as="span" className="supplier-sub">
                      {r.contract.naam}
                      {isMine && ' · je huidige leverancier'}
                      {isChosen && ` · jouw keuze per ${new Date(KEUZE.ingang).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}`}
                    </Rich>
                  </span>
                  <span className="supplier-track" aria-hidden="true">
                    <span className={`supplier-bar ${r.contract.type}`} style={{ width: `${(r.total / max) * 100}%` }} />
                  </span>
                  <span className="supplier-total">
                    <strong>{fmt.eur(r.total)}</strong>
                    <Rich as="span" className="supplier-sub">{fmt.eur(r.total / 12)} p/m</Rich>
                  </span>
                  <span className="supplier-delta">{i === 0 ? 'goedkoopst' : `+${fmt.eur(r.total - rows[0].total)}`}</span>
                </button>
                {open === id && (
                  <div className="supplier-detail">
                    <div>
                      <span className="k">Stroom en energiebelasting</span>
                      <span className="v small">{fmt.eur(r.stroom)}</span>
                    </div>
                    <div>
                      <span className="k">Teruglevering (vergoeding min kosten)</span>
                      <span className="v small">{fmt.eur(r.teruglevering)}</span>
                    </div>
                    <div>
                      <span className="k">Vaste leveringskosten{r.vasteKostenGeschat ? ' (aanname)' : ''}</span>
                      <span className="v small">{fmt.eur(r.vast)}</span>
                    </div>
                    <div>
                      <span className="k">Netbeheer en vermindering EB</span>
                      <span className="v small">{fmt.eur(r.overig)}</span>
                    </div>
                    <Rich as="p" className="hint">
                      {r.contract.type === 'vast'
                        ? `Stroom ${fmt.perKwh(r.contract.stroomAllIn2026 ?? 0)} per kWh nu (incl. belasting 2026); teruglevering ${fmt.perKwh(r.contract.tlv2027 ?? 0)} vergoeding, ${fmt.perKwh(r.contract.tlk2027 ?? 0)} kosten.`
                        : `Beursprijs + ${fmt.perKwh(r.contract.opslag ?? 0)} per kWh; teruglevering beursprijs${r.contract.terugleverBonus ? ` + ${fmt.pct(r.contract.terugleverBonus)} bonus` : ''}${
                            r.contract.terugleverOpslag ? ` ${r.contract.terugleverOpslag > 0 ? '−' : '+'} ${fmt.perKwh(Math.abs(r.contract.terugleverOpslag))}` : ''
                          }. Panelen afschakelen bij negatieve prijs.`}{' '}
                      {r.contract.opmerking ?? ''} Bron: {r.contract.bron}.
                    </Rich>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <Rich as="p" className="hint">
          Aannames: het kale stroomtarief van vaste contracten blijft in 2027 gelijk aan het aanbod van nu; energiebelasting 2027
          volgens het Belastingplan (voorstel). Dynamisch rekent met de beursprijzen van {priceLabel(priceYear)}. Vaste leveringskosten die een
          leverancier niet publiceert, staan op {fmt.eur2(data.vasteKostenAanname)} per maand (aanname). Welkomstkortingen tellen niet
          mee. Bijgewerkt: {data.bijgewerkt}.
        </Rich>
        <Rich as="p" className="hint">
          Bronnen:{' '}
          {data.bronnen.map((b, i) => (
            <span key={b.url}>
              {i > 0 && ', '}
              <a href={b.url} target="_blank" rel="noreferrer">
                {b.naam}
              </a>
            </span>
          ))}
        </Rich>
      </Card>

      {offers.map((o) => (
        <OfferCard key={o.id} offer={o} rows={all} year={year} />
      ))}

      <MonthlyBill rows={all} year={year} current={current} termijnbedrag={termijnbedrag} />
    </>
  );
}
