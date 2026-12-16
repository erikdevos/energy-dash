import { KEUZE, priceLabel } from '../model/defaults';
import { useEffect, useMemo, useState } from 'react';
import type { SupplierData, SupplierRow } from '../model/suppliers';
import { Card } from './Card';
import { Segmented } from './controls';
import { run } from '../model/costs';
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

/** zoveel staan er standaard in de lijst: de beste vaste en de beste dynamische contracten, plus jouw huidige en gekozen contract */
const TOP_VAST = 5;
const TOP_DYN = 4;
const STALE_DAYS = 30;
const MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

/** "1 november 2026" naar een datum; null als het formaat afwijkt */
function parseNl(text: string): Date | null {
  const m = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(text.trim());
  const mi = m ? MAANDEN.indexOf(m[2].toLowerCase()) : -1;
  return m && mi >= 0 ? new Date(Number(m[3]), mi, Number(m[1])) : null;
}

/** hoeveel keer de beursprijzen van het gegevensjaar het gekozen dynamische contract nog goedkoper blijft dan het beste vaste */
const TEST_FACTORS = [1.5, 2, 3, 4];

export function SuppliersTab({ data, nowRows, planRows, plansActive, current, priceYear, year, termijnbedrag }: Props) {
  const [household, setHousehold] = useState<'nu' | 'plannen'>(plansActive ? 'plannen' : 'nu');
  const [filter, setFilter] = useState<Filter>('alles');
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [now] = useState(() => Date.now());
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
  const chosen = all.find((r) => r.contract.leverancier === KEUZE.leverancier && r.contract.type === 'dynamisch');
  const isKeep = (r: SupplierRow) => (r.contract.leverancier === current && r.contract.type === 'vast') || r === chosen;
  const seen = { vast: 0, dynamisch: 0 };
  const shown = rows
    .map((r, rank) => {
      const n = ++seen[r.contract.type];
      return { r, rank, show: showAll || isKeep(r) || n <= (r.contract.type === 'vast' ? TOP_VAST : TOP_DYN) };
    })
    .filter((x) => x.show);
  const hidden = rows.length - shown.length;

  // hoe ver kunnen de beursprijzen stijgen voordat het beste vaste contract goedkoper wordt?
  const robust = useMemo(() => {
    if (!chosen || !bestVast) return null;
    let ok = 0;
    for (const f of TEST_FACTORS) {
      const own = run({ ...chosen.scenario, contract: { ...chosen.scenario.contract, prijsSchaal: f } }, year).total;
      if (own < bestVast.total) ok = f;
      else break;
    }
    return ok;
  }, [chosen, bestVast, year]);

  const updated = parseNl(data.bijgewerkt);
  const ageDays = updated ? Math.floor((now - updated.getTime()) / 86_400_000) : 0;
  const stale = ageDays > STALE_DAYS;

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
          <span className="kpi-value">{mine ? `${fmt.eurTerug(mine.total)} per jaar` : '-'}</span>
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
        {chosen && bestVast && (
          <p className="advice tone-good">
            Je keuze, {chosen.contract.leverancier} ({chosen.contract.type}), staat op {fmt.eur(chosen.total)} per jaar:{' '}
            {chosen.total < bestVast.total ? `${fmt.eur(bestVast.total - chosen.total)} onder` : `${fmt.eur(chosen.total - bestVast.total)} boven`} het beste vaste
            contract ({bestVast.contract.leverancier}).{' '}
            {robust === null
              ? ''
              : robust === 0
                ? `Bij hogere beursprijzen dan ${priceLabel(priceYear)} wordt vast goedkoper.`
                : robust === TEST_FACTORS[TEST_FACTORS.length - 1]
                  ? `Zelfs bij beursprijzen van ${robust}× die van ${priceLabel(priceYear)} blijft dit goedkoper.`
                  : `Het blijft goedkoper bij beursprijzen van ${robust}× die van ${priceLabel(priceYear)}; bij ${TEST_FACTORS[TEST_FACTORS.indexOf(robust) + 1]}× wint het beste vaste contract.`}
          </p>
        )}
        {stale && (
          <p className="hint">
            <span className="pill pill-warn">Gegevens van {data.bijgewerkt}</span> De leveranciersprijzen zijn {ageDays} dagen oud. Controleer ze voor je
            tekent.
          </p>
        )}
        {household === 'plannen' && !plansActive && (
          <Rich as="p" className="hint">Er staan nog geen plannen aan. Zet ze aan op het Overzicht om het effect te zien.</Rich>
        )}
        <div className="supplier-list" role="list">
          {shown.map(({ r, rank: i }) => {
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
        {(hidden > 0 || showAll) && rows.length > TOP_VAST + TOP_DYN && (
          <button type="button" className="ghost-btn" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Toon minder' : `Toon alle ${rows.length} (nog ${hidden})`}
          </button>
        )}
        <Rich as="p" className="hint">
          Aannames: het kale stroomtarief van vaste contracten blijft in 2027 gelijk aan het aanbod van nu; energiebelasting 2027
          volgens het Belastingplan (voorstel). Dynamisch rekent met de beursprijzen van {priceLabel(priceYear)}, dus een schatting en geen voorspelling. Vaste leveringskosten die een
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
