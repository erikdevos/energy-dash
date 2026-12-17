import { KEUZE, ROLLING_PRICE_YEAR, priceLabel } from '../model/defaults';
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

/** zoveel staan er standaard in de lijst: de beste vaste en de beste dynamische contracten, plus jouw huidige en gekozen contract */
const TOP_VAST = 3;
const TOP_DYN = 3;
const STALE_DAYS = 30;
const MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

/** "1 november 2026" naar een datum; null als het formaat afwijkt */
function parseNl(text: string): Date | null {
  const m = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(text.trim());
  const mi = m ? MAANDEN.indexOf(m[2].toLowerCase()) : -1;
  return m && mi >= 0 ? new Date(Number(m[3]), mi, Number(m[1])) : null;
}

/** vermenigvuldigers van de beursprijzen voor de gevoeligheid van je keuze */
const SENS_FACTORS = [1, 1.5, 2, 3];

export function SuppliersTab({ data, nowRows, planRows, plansActive, current, priceYear, year, termijnbedrag }: Props) {
  const [household, setHousehold] = useState<'nu' | 'plannen'>(plansActive ? 'plannen' : 'nu');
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
  // het andere prijsjaar erbij, voor de bandbreedte van je keuze
  const altYear = priceYear === ROLLING_PRICE_YEAR ? 2025 : ROLLING_PRICE_YEAR;
  const [altData, setAltData] = useState<YearData | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .prices(altYear)
      .then((p) => alive && setAltData({ ...year, priceYear: p.year, epex: p.prices }))
      .catch(() => alive && setAltData(null));
    return () => {
      alive = false;
    };
  }, [altYear, year]);
  const all = household === 'plannen' ? planRows : nowRows;
  const bestVast = all.find((r) => r.contract.type === 'vast');
  const mine = all.find((r) => r.contract.leverancier === current && r.contract.type === 'vast');
  const chosen = all.find((r) => r.contract.leverancier === KEUZE.leverancier && r.contract.type === 'dynamisch');
  const max = Math.max(...all.map((r) => r.total), 1);
  const dyn = all.filter((r) => r.contract.type === 'dynamisch');
  const vast = all.filter((r) => r.contract.type === 'vast');

  // hoe reageert je keuze op hogere beursprijzen, ten opzichte van het beste vaste contract?
  const sens = useMemo(
    () =>
      chosen && bestVast
        ? SENS_FACTORS.map((f) => ({
            f,
            own: run({ ...chosen.scenario, contract: { ...chosen.scenario.contract, prijsSchaal: f } }, year).total,
          }))
        : [],
    [chosen, bestVast, year],
  );

  const updated = parseNl(data.bijgewerkt);
  const ageDays = updated ? Math.floor((now - updated.getTime()) / 86_400_000) : 0;
  const stale = ageDays > STALE_DAYS;
  const hero = chosen ?? all[0];
  const altTotal = chosen && altData && hero === chosen ? run(chosen.scenario, altData).total : null;

  const column = (title: string, note: string, list: SupplierRow[], top: number) => {
    const shown = list.map((r, rank) => ({ r, rank })).filter(({ r, rank }) => showAll || rank < top || r === chosen || r === mine);
    return (
      <div className="lev-col">
        <div className="lev-col-head">
          <h3>{title}</h3>
          <span>{note}</span>
        </div>
        {shown.map(({ r, rank }) => {
          const id = r.contract.id;
          const isMine = r === mine;
          const isChosen = r === chosen;
          return (
            <div key={id} className={`lev-item ${isChosen ? 'chosen' : isMine ? 'mine' : ''}`}>
              <button type="button" className="lev-row" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                <span className="lev-rank">{rank + 1}</span>
                <span className="lev-name">
                  <strong>{r.contract.leverancier}</strong>
                  {(isChosen || isMine) && <em>{isChosen ? 'jouw keuze' : 'nu'}</em>}
                </span>
                <span className="lev-price">
                  <strong>{fmt.eurTerug(r.total)}</strong>
                  <small>{fmt.eur(r.total / 12)} p/m</small>
                </span>
                <span className="lev-track" aria-hidden="true">
                  <span className={`lev-bar ${r.contract.type}`} style={{ width: `${Math.max(2, (r.total / max) * 100)}%` }} />
                </span>
              </button>
              {open === id && (
                <div className="lev-detail">
                  <div>
                    <span>Stroom en energiebelasting</span>
                    <strong>{fmt.eurTerug(r.stroom)}</strong>
                  </div>
                  <div>
                    <span>Teruglevering</span>
                    <strong>{fmt.eurTerug(r.teruglevering)}</strong>
                  </div>
                  <div>
                    <span>Vaste leveringskosten{r.vasteKostenGeschat ? ' (aanname)' : ''}</span>
                    <strong>{fmt.eurTerug(r.vast)}</strong>
                  </div>
                  <div>
                    <span>Netbeheer en vermindering EB</span>
                    <strong>{fmt.eurTerug(r.overig)}</strong>
                  </div>
                  <Rich as="p" className="hint">
                    {r.contract.naam}.{' '}
                    {r.contract.type === 'vast'
                      ? `Stroom ${fmt.perKwh(r.contract.stroomAllIn2026 ?? 0)} per kWh (incl. belasting 2026); teruglevering ${fmt.perKwh(r.contract.tlv2027 ?? 0)} vergoeding, ${fmt.perKwh(r.contract.tlk2027 ?? 0)} kosten.`
                      : `Beursprijs + ${fmt.perKwh(r.contract.opslag ?? 0)} per kWh; teruglevering beursprijs${r.contract.terugleverBonus ? ` + ${fmt.pct(r.contract.terugleverBonus)} bonus` : ''}. Panelen schakelen af bij een negatieve prijs.`}{' '}
                    {r.contract.opmerking ?? ''} Bron: {r.contract.bron}.
                  </Rich>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <>
      {hero && (
        <section className="card lev-hero span-2" aria-label="Jouw keuze">
          <div className="lev-hero-main">
            <span className="lev-eyebrow">
              {chosen ? `Jouw keuze per ${new Date(KEUZE.ingang).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Goedkoopst voor jou in 2027'}
            </span>
            <h2 className="lev-hero-name">{hero.contract.leverancier}</h2>
            <p className="lev-hero-price">
              <strong>{fmt.eurTerug(hero.total)}</strong> per jaar <span>· {fmt.eur(hero.total / 12)} per maand</span>
            </p>
            {altTotal !== null && (
              <p className="lev-range">
                Bandbreedte: {fmt.eurTerug(Math.min(hero.total, altTotal))} tot {fmt.eurTerug(Math.max(hero.total, altTotal))} per jaar, afhankelijk van de beursprijzen
                ({priceLabel(priceYear)} of {priceLabel(altYear)}).
              </p>
            )}
            {bestVast && (
              <p className="lev-verdict">
                {hero.total < bestVast.total
                  ? `${fmt.eur(bestVast.total - hero.total)} goedkoper dan het beste vaste contract (${bestVast.contract.leverancier})`
                  : `${fmt.eur(hero.total - bestVast.total)} duurder dan het beste vaste contract (${bestVast.contract.leverancier})`}
                {mine && hero !== mine && mine.total > hero.total ? ` en ${fmt.eur(mine.total - hero.total)} goedkoper dan blijven bij ${current}` : ''}.
              </p>
            )}
          </div>
          <div className="lev-compare" aria-label="Vergelijking per jaar">
            {[
              hero && { key: 'h', label: `${hero.contract.leverancier}${chosen ? ' (jouw keuze)' : ''}`, total: hero.total, type: hero.contract.type },
              bestVast && hero !== bestVast && { key: 'v', label: `${bestVast.contract.leverancier} (beste vaste)`, total: bestVast.total, type: 'vast' as const },
              mine && mine !== bestVast && mine !== hero && { key: 'm', label: `${current} (blijven)`, total: mine.total, type: 'vast' as const },
            ]
              .filter((x): x is { key: string; label: string; total: number; type: 'vast' | 'dynamisch' } => Boolean(x))
              .map((x) => (
                <div key={x.key} className="lev-compare-row">
                  <span>{x.label}</span>
                  <span className="lev-track" aria-hidden="true">
                    <span className={`lev-bar ${x.type}`} style={{ width: `${Math.max(2, (x.total / max) * 100)}%` }} />
                  </span>
                  <strong>{fmt.eurTerug(x.total)}</strong>
                </div>
              ))}
          </div>
          {sens.length > 0 && bestVast && (
            <div className="lev-sens">
              <span className="lev-sens-title">Als de beursprijzen stijgen (ten opzichte van {priceLabel(priceYear)})</span>
              <ul>
                {sens.map(({ f, own }) => {
                  const wins = own < bestVast.total;
                  return (
                    <li key={f} className={wins ? 'wins' : 'loses'}>
                      <span>{f.toLocaleString('nl-NL')}× prijs</span>
                      <strong>{fmt.eur(own)}</strong>
                      <small>{wins ? 'nog goedkoper dan vast' : 'vast wint'}</small>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      )}

      <Card
        title="Alle leveranciers voor 2027"
        subtitle="Verwachte kosten per jaar op jouw verbruik, zonder saldering. Klik een regel voor de opbouw."
        className="span-2"
        actions={
          <Segmented
            value={household}
            options={[
              { value: 'nu', label: 'Zoals nu' },
              { value: 'plannen', label: 'Met plannen' },
            ]}
            onChange={setHousehold}
          />
        }
      >
        {household === 'plannen' && !plansActive && <Rich as="p" className="hint">Er staan nog geen plannen aan. Zet ze aan op het Overzicht om het effect te zien.</Rich>}
        <div className="lev-cols">
          {column('Dynamisch', 'beursprijs per uur', dyn, TOP_DYN)}
          {column('Vast', '1 jaar vast', vast, TOP_VAST)}
        </div>
        {(dyn.length > TOP_DYN || vast.length > TOP_VAST) && (
          <button type="button" className="ghost-btn" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Toon minder' : `Toon alle ${all.length}`}
          </button>
        )}
        <details className="lev-notes">
          <summary>Aannames en bronnen</summary>
          <Rich as="p" className="hint">
            Het kale stroomtarief van vaste contracten blijft in 2027 gelijk aan het aanbod van nu; energiebelasting 2027 volgens het Belastingplan (voorstel).
            Dynamisch rekent met de beursprijzen van {priceLabel(priceYear)}, dus een schatting en geen voorspelling. Vaste leveringskosten die een leverancier
            niet publiceert, staan op {fmt.eur2(data.vasteKostenAanname)} per maand (aanname). Welkomstkortingen tellen niet mee. Bijgewerkt: {data.bijgewerkt}.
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
        </details>
        {stale && (
          <p className="lev-stale">
            <span className="pill pill-warn">Prijzen van {data.bijgewerkt}</span> {ageDays} dagen oud. Controleer ze voor je tekent.
          </p>
        )}
      </Card>

      {offers.map((o) => (
        <OfferCard key={o.id} offer={o} rows={all} year={year} />
      ))}

      <MonthlyBill rows={all} year={year} current={current} termijnbedrag={termijnbedrag} />
    </>
  );
}
