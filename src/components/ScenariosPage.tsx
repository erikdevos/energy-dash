import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { run, selfConsumption, selfSufficiency } from '../model/costs';
import { KEUZE, type ContractPreset } from '../model/defaults';
import { KEUZES, maakBasis, metContract, terugverdien, type Keuze } from '../model/keuzes';
import type { Outcome, Scenario, YearData } from '../model/types';
import { Card } from './Card';
import { CostBreakdown } from './CostBreakdown';
import { fmt } from './charts/scale';
import '../styles/scenarios.css';

/*
 * Scenario's: 2027 met de keuzes die al gemaakt zijn als vertrekpunt, en daaronder alleen wat nog open is.
 * Elk bedrag is het verschil met hetzelfde huis zonder (of met) juist die ene keuze, gegeven alles wat verder aan staat.
 */

type Contract = 'dyn2027' | 'vast2027';

interface Props {
  /** direct bij te werken door de schakelaars */
  scenario: Scenario;
  /** zelfde scenario, maar mag even achterlopen: hiermee wordt gerekend */
  deferred: Scenario;
  outcome: Outcome;
  start: Scenario;
  contracts: Record<Contract, ContractPreset>;
  contract: Contract;
  onContract: (c: Contract) => void;
  data: YearData;
  onChange: (fn: (s: Scenario) => Scenario) => void;
  onReset: () => void;
  /** de instellingen achter het model, ingeklapt onderaan */
  assumptions: ReactNode;
}

interface Row {
  keuze: Keuze;
  blocked: string | null;
  /** € per jaar door deze keuze; negatief = goedkoper */
  effect: number;
}

/** "€ 134 minder" of "€ 125 meer" */
function Effect({ value }: { value: number }) {
  if (Math.abs(value) < 1) return <span className="keuze-effect muted">€ 0</span>;
  return (
    <span className={`keuze-effect ${value < 0 ? 'good' : 'bad'}`}>
      {fmt.eur(Math.abs(value))} {value < 0 ? 'minder' : 'meer'}
    </span>
  );
}

function KeuzeRow({ label, detail, on, disabled, onToggle, effect, note }: { label: string; detail: string; on: boolean; disabled?: boolean; onToggle: () => void; effect: ReactNode; note?: string }) {
  const id = useId();
  return (
    <li className={`keuze ${on ? 'is-on' : ''} ${disabled ? 'is-blocked' : ''}`}>
      <input id={id} type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} onChange={onToggle} />
      <label htmlFor={id}>
        <strong>{label}</strong>
        <small>{detail}</small>
      </label>
      <span className="keuze-uitkomst">
        {effect}
        {note && <small>{note}</small>}
      </span>
    </li>
  );
}

/** Een tegoed staat als "€ 5 terug", niet als "€ -5". */
function Total({ value }: { value: number }) {
  return (
    <>
      {fmt.eur(Math.abs(value))} <small className="kpi-unit">{value <= -0.5 ? 'terug per jaar' : 'per jaar'}</small>
    </>
  );
}

export function ScenariosPage({ scenario, deferred, outcome, start, contracts, contract, onContract, data, onChange, onReset, assumptions }: Props) {
  const basis = useMemo(() => maakBasis(start, contracts.dyn2027), [start, contracts]);
  const basisOutcome = useMemo(() => run(basis, data), [basis, data]);
  const rows: Row[] = useMemo(
    () =>
      KEUZES.map((keuze) => {
        const blocked = keuze.geblokkeerd?.(deferred) ?? null;
        if (blocked) return { keuze, blocked, effect: 0 };
        const on = keuze.aan(deferred, start);
        const other = run(keuze.zet(deferred, start, !on), data).total;
        return { keuze, blocked, effect: on ? outcome.total - other : other - outcome.total };
      }),
    [deferred, start, data, outcome],
  );
  // wat Zonneplan scheelt met het contract dat je krijgt als je niets doet, bij dezelfde keuzes in huis
  const contractEffect = useMemo(() => {
    const cost = (c: Contract) => (c === contract ? outcome.total : run(metContract(deferred, start, contracts[c]), data).total);
    return cost('dyn2027') - cost('vast2027');
  }, [deferred, start, contracts, contract, data, outcome]);

  const toggle = (k: Keuze) => onChange((s) => k.zet(s, start, !k.aan(s, start)));
  const row = ({ keuze, blocked, effect }: Row) => {
    const prijs = keuze.prijs?.(deferred);
    return (
      <KeuzeRow
        key={keuze.id}
        label={keuze.label}
        detail={keuze.detail}
        on={!blocked && keuze.aan(scenario, start)}
        disabled={!!blocked}
        onToggle={() => toggle(keuze)}
        effect={blocked ? <span className="keuze-effect muted">{blocked}</span> : <Effect value={effect} />}
        note={!blocked && prijs ? terugverdien(prijs, -effect) : undefined}
      />
    );
  };

  const changed = JSON.stringify(scenario) !== JSON.stringify(basis);
  const delta = outcome.total - basisOutcome.total;
  const deltaText = Math.abs(delta) < 1 ? 'gelijk aan je basis' : `${fmt.eur(Math.abs(delta))} ${delta < 0 ? 'lager' : 'hoger'} dan je basis (${fmt.eurTerug(basisOutcome.total)})`;
  const deltaTone = Math.abs(delta) < 1 ? '' : delta < 0 ? 'good' : 'bad';
  const t = outcome.totals;

  // vaste totaalbalk: verschijnt zodra het grote bedrag uit beeld scrolt
  const valueRef = useRef<HTMLParagraphElement>(null);
  const [heroOut, setHeroOut] = useState(false);
  useEffect(() => {
    const el = valueRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(([e]) => setHeroOut(!e.isIntersecting), { threshold: 0 });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return (
    <>
      <div className="total-bar-wrap span-2">
        <div className={`total-bar ${heroOut ? 'on' : ''}`} aria-hidden={!heroOut}>
          <span className="total-bar-label">2027 met je keuzes</span>
          <strong className="total-bar-value">
            <Total value={outcome.total} />
          </strong>
          <span className={`total-bar-delta ${deltaTone}`}>{deltaText}</span>
        </div>
      </div>

      <section className="card span-2 keuze-hero" aria-label="2027 met je keuzes">
        <div className="keuze-totaal" aria-live="polite">
          <p className="hero-label">Stroomkosten in 2027</p>
          <p ref={valueRef} className="hero-value">
            <Total value={outcome.total} />
          </p>
          <p className="hero-sub">
            ongeveer {fmt.eur(Math.abs(outcome.total) / 12)} {outcome.total <= -0.5 ? 'terug ' : ''}per maand
          </p>
          <span className={`keuze-delta ${deltaTone}`}>{deltaText}</span>
        </div>
        <div>
          <h2 className="keuze-kop">Je basis: dit heb je gekozen</h2>
          <ul className="keuzes">
            <KeuzeRow
              label={`${KEUZE.leverancier} ${KEUZE.naam}`}
              detail="in plaats van Greenchoice variabel"
              on={contract === 'dyn2027'}
              onToggle={() => onContract(contract === 'dyn2027' ? 'vast2027' : 'dyn2027')}
              effect={<Effect value={contractEffect} />}
            />
            {rows.filter((r) => r.keuze.soort === 'gekozen').map(row)}
          </ul>
        </div>
      </section>

      <Card
        title="Wat je nog kunt kiezen"
        subtitle="Per jaar, bovenop wat al aan staat. Zet iets aan en de andere bedragen rekenen mee."
        className="span-2"
        actions={
          changed && (
            <button type="button" className="ghost-btn" onClick={onReset}>
              Terug naar je basis
            </button>
          )
        }
      >
        <ul className="keuzes keuzes-open">{rows.filter((r) => r.keuze.soort === 'open').map(row)}</ul>
        <p className="hint">
          Het model stuurt de batterij perfect, omdat het de prijzen en de zon van de komende 24 uur al kent. In de praktijk levert hij minder op en duurt terugverdienen langer. Tel de bedragen niet zomaar op: keuzes nemen deels elkaars werk over.
        </p>
      </Card>

      <details className="card span-2 keuze-fold">
        <summary>
          <span>Waar komt dit bedrag vandaan?</span>
          <small>kosten en kWh</small>
        </summary>
        <div className="stat-grid">
          {[
            ['Verbruik', fmt.kwh(t.load)],
            ['Opwek zonnepanelen', fmt.kwh(t.pv)],
            ['Van het net', fmt.kwh(t.imp)],
            ['Teruggeleverd', fmt.kwh(t.exp)],
            ['Zonnestroom zelf gebruikt', fmt.pct(selfConsumption(t))],
            ['Zelfvoorzienend', fmt.pct(selfSufficiency(t, deferred.batterij.rendement))],
          ].map(([label, value]) => (
            <div className="stat" key={label}>
              <span className="stat-label">{label}</span>
              <span className="stat-value">{value}</span>
            </div>
          ))}
        </div>
        <CostBreakdown outcome={outcome} reference={basisOutcome} />
      </details>

      <details className="card span-2 keuze-fold">
        <summary>
          <span>Aannames aanpassen</span>
          <small>tarieven, zonnepanelen, verbruik, verwarming en data</small>
        </summary>
        {assumptions}
      </details>
    </>
  );
}
