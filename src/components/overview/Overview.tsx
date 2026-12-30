import { MaandKostenCard } from '../MaandKostenCard';
import { WinterRiskCard } from '../WinterRiskCard';
import { KEUZE } from '../../model/defaults';
import { useState } from 'react';
import type { Insight } from '../../model/insights';
import { PLAN_LABELS, PLAN_ORDER, type PlanId, type Step } from '../../model/overview';
import type { Settlement } from '../../model/settlement';
import type { Outcome, Scenario } from '../../model/types';
import { Card } from '../Card';
import { Segmented } from '../controls';
import { fmt } from '../charts/scale';
import { TermijnInput } from '../TermijnInput';
import { EnergySplit } from './EnergySplit';
import { Waterfall } from './Waterfall';
import { Rich } from '../Rich';

export type Tab = 'overzicht' | 'doel' | 'nu' | 'meters' | 'verbruik' | 'zonnepanelen' | 'verwarming' | 'batterij' | 'scenarios' | 'leveranciers' | 'apparaten' | 'gegevens';

interface Props {
  settlement: Settlement | null;
  termijnbedrag: number;
  onTermijnbedrag: (v: number) => void;
  /** kosten nu (huidig contract) */
  now: number;
  /** 2027 met het gekozen contract, zonder en met plannen */
  statusQuo2027: number;
  withPlans2027: number;
  contract: 'dyn2027' | 'vast2027';
  onContract: (c: 'dyn2027' | 'vast2027') => void;
  steps: Step[];
  plansOn: Record<PlanId, boolean>;
  onTogglePlan: (id: PlanId) => void;
  insights: Insight[];
  onTab: (t: Tab) => void;
  /** je gekozen contract vanaf 2027, voor de kosten per maand op je eigen metingen */
  keuzeContract: Scenario | null;
  nowOutcome: Outcome;
  plannedOutcome: Outcome | null;
}

const contractName = { dyn2027: 'Zonneplan-contract (dynamisch)', vast2027: 'Greenchoice variabel' };

export function Overview(p: Props) {
  const anyPlan = Object.values(p.plansOn).some(Boolean);
  const [splitView, setSplitView] = useState<'balken' | 'treemap'>('balken');
  const s = p.settlement;
  // hoort bij het bedrag in de titel: met je plannen als die aan staan
  const delta = (anyPlan ? p.withPlans2027 : p.statusQuo2027) - p.now;
  // het plan dat het meest oplevert, van de plannen die aanstaan
  const bestPlan = p.steps.filter((x) => x.kind === 'delta' && x.toggle?.on && x.value < 0).sort((a, b) => a.value - b.value)[0];
  return (
    <>
      <section className="sit span-2" aria-label="Jouw situatie">
        <div className="sit-top">
          <div className="sit-main">
            <span className="eyebrow">Jouw situatie</span>
            <h2 className="sit-title">
              {anyPlan
                ? `Vanaf 2027 betaal je zo'n ${fmt.eur(p.withPlans2027)} per jaar voor stroom, met jouw plannen en na het stoppen van saldering.`
                : `Vanaf 2027 betaal je zo'n ${fmt.eur(p.statusQuo2027)} per jaar voor stroom na het stoppen van saldering.`}
            </h2>
            <Rich as="p" className="sit-sub">
              Per 1 januari 2027: {KEUZE.leverancier} {KEUZE.naam}, voorschot {fmt.eur2(KEUZE.voorschotPerMaand)} per maand (aanbod {fmt.eur(KEUZE.jaarkostenAanbod)} per jaar).
            </Rich>
            <Rich as="p" className="sit-sub">
              {delta > 0
                ? `Dat is ${fmt.eur(delta)} meer dan nu, vooral doordat de saldering stopt.`
                : `Dat is ${fmt.eur(-delta)} minder dan nu.`}{' '}
              {anyPlan
                ? `Je plannen schelen zo'n ${fmt.eur(p.statusQuo2027 - p.withPlans2027)} per jaar${bestPlan ? `, met ${bestPlan.label.toLowerCase()} als grootste besparing (${fmt.eur(-bestPlan.value)} per jaar)` : ''}.`
                : 'Zet hieronder je plannen aan om te zien wat ze opleveren.'}
            </Rich>
          </div>
          <div className="sit-aside">
            <button type="button" className="primary-btn" onClick={() => p.onTab('doel')}>
              Naar Doel 2027
            </button>
          </div>
        </div>
        <div className="sit-stats">
          <div className="stat-block">
            <span className="kpi-label">Dit jaar · eindnota 31 december</span>
            {s ? (
              <span className={`kpi-value ${s.saldo <= 0 ? 'good' : 'bad'}`}>
                {s.saldo <= 0 ? fmt.eur(-s.saldo) : fmt.eur(s.saldo)} <small className="kpi-unit">{s.saldo <= 0 ? 'terug' : 'bijbetalen'}</small>
              </span>
            ) : (
              <span className="kpi-value">-</span>
            )}
            <Rich as="span" className="kpi-sub">Je vaste contract én de saldering stoppen op 1 januari 2027.</Rich>
            <div className="kpi-inline">
              <span className="k">Termijnbedrag per maand</span>
              <TermijnInput value={p.termijnbedrag} onChange={p.onTermijnbedrag} />
            </div>
          </div>
          <div className="stat-block">
            <span className="kpi-label">Vanaf 2027 · zonder plannen</span>
            <span className="kpi-value">
              {fmt.eur(p.statusQuo2027)} <small className="kpi-unit">per jaar</small>
            </span>
            <Rich as="span" className="kpi-sub">
              met een {contractName[p.contract]}. Nu is dat {fmt.eurPerJaar(p.now)}.
            </Rich>
          </div>
          <div className="stat-block highlight">
            <span className="kpi-label">Vanaf 2027 · met jouw plannen</span>
            {anyPlan ? (
              <span className="kpi-value good">
                {fmt.eur(p.withPlans2027)} <small className="kpi-unit">per jaar</small>
              </span>
            ) : (
              <span className="kpi-value empty">Kies een plan</span>
            )}
            <Rich as="span" className="kpi-sub">
              {anyPlan
                ? `Je plannen schelen zo'n ${fmt.eur(p.statusQuo2027 - p.withPlans2027)} per jaar.`
                : 'Zet hieronder een plan aan (airco, apparaten overdag, thuisbatterij) en zie wat het oplevert.'}
            </Rich>
          </div>
        </div>
      </section>

      <Card
        title="De weg naar 2027"
        subtitle="Wat er met je jaarlijkse stroomkosten gebeurt als de saldering stopt, en wat elk plan terugwint."
        className="span-2"
        actions={
          <div className="chip-row" role="radiogroup" aria-label="Contract in 2027">
            {(['dyn2027', 'vast2027'] as const).map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={p.contract === c}
                className={`chip ${p.contract === c ? 'chip-on' : ''}`}
                onClick={() => p.onContract(c)}
              >
                {c === 'dyn2027' ? 'Zonneplan (jouw keuze)' : 'Greenchoice (niets doen)'}
              </button>
            ))}
          </div>
        }
      >
        <div className="plan-toggles" aria-label="Jouw plannen">
          <span className="k">Jouw plannen:</span>
          {PLAN_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className={`plan-toggle ${p.plansOn[id] ? 'on' : ''}`}
              aria-pressed={p.plansOn[id]}
              onClick={() => p.onTogglePlan(id)}
            >
              <span className="plan-dot" aria-hidden="true" />
              {PLAN_LABELS[id]}
            </button>
          ))}
        </div>
        <Waterfall steps={p.steps} />
        <Rich as="p" className="hint">
          Bedragen zijn verwachte stroomkosten per jaar, incl. vaste kosten, netbeheer en vermindering energiebelasting. Pellets
          vallen erbuiten. De aannames per plan pas je aan onder <button type="button" className="link-btn" onClick={() => p.onTab('scenarios')}>Scenario's</button>.
        </Rich>
      </Card>

      <section className="insights span-2" aria-label="Inzichten">
        {p.insights.map((i) => (
          <article key={i.id} className={`insight tone-${i.tone}`}>
            <h3>{i.title}</h3>
            <p>
              <strong className="insight-value">{i.value}</strong> {i.text}
            </p>
            {i.tab && (
              <button type="button" className="link-btn" onClick={() => p.onTab(i.tab!)}>
                Bekijk details
              </button>
            )}
          </article>
        ))}
      </section>

      {p.keuzeContract && <MaandKostenCard contract={p.keuzeContract} />}

      <WinterRiskCard />

      <Card
        title="Waar gaat je stroom naartoe"
        subtitle="Je verbruik in huis per jaar, per onderdeel."
        className="span-2"
        actions={
          <>
            <Segmented
              label="Weergave"
              value={splitView}
              options={[
                { value: 'balken', label: 'Balken' },
                { value: 'treemap', label: 'Treemap' },
              ]}
              onChange={setSplitView}
            />
            <button type="button" className="ghost-btn" onClick={() => p.onTab('verbruik')}>
              Per maand
            </button>
          </>
        }
      >
        <EnergySplit now={p.nowOutcome} planned={anyPlan ? p.plannedOutcome : null} view={splitView} />
      </Card>
    </>
  );
}
