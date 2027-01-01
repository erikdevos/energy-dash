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
import { EnergySplit } from './EnergySplit';
import { Waterfall } from './Waterfall';
import { Rich } from '../Rich';

export type Tab = 'overzicht' | 'doel' | 'nu' | 'meters' | 'verbruik' | 'zonnepanelen' | 'verwarming' | 'batterij' | 'scenarios' | 'leveranciers' | 'apparaten' | 'gegevens';

interface Props {
  settlement: Settlement | null;
  /** kosten per jaar in 2026, met saldering en het oude contract */
  before: number;
  /** kosten per jaar met je contract van nu, zonder en met plannen */
  now: number;
  withPlans: number;
  steps: Step[];
  plansOn: Record<PlanId, boolean>;
  onTogglePlan: (id: PlanId) => void;
  insights: Insight[];
  onTab: (t: Tab) => void;
  /** je contract van nu, voor de kosten per maand op je eigen metingen */
  keuzeContract: Scenario | null;
  nowOutcome: Outcome;
  plannedOutcome: Outcome | null;
}

const datum = (iso: string) => new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });

export function Overview(p: Props) {
  const anyPlan = Object.values(p.plansOn).some(Boolean);
  const [splitView, setSplitView] = useState<'balken' | 'treemap'>('balken');
  const s = p.settlement;
  const extra = p.now - p.before;
  const voorschot = KEUZE.voorschotPerMaand * 12;
  const tekort = p.now - voorschot;
  const saved = p.now - p.withPlans;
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
                ? `Je betaalt nu zo'n ${fmt.eur(p.now)} per jaar voor stroom. Met je plannen wordt dat ${fmt.eurTerug(p.withPlans)}.`
                : `Je betaalt nu zo'n ${fmt.eur(p.now)} per jaar voor stroom.`}
            </h2>
            <Rich as="p" className="sit-sub">
              Sinds {datum(KEUZE.ingang)} heb je {KEUZE.leverancier} {KEUZE.naam} en is de saldering voorbij. Met hetzelfde verbruik kwam je in 2026 uit op {fmt.eurTerug(p.before)}; een jaar
              is nu dus {fmt.eur(Math.abs(extra))} {extra >= 0 ? 'duurder' : 'goedkoper'}.
            </Rich>
            <Rich as="p" className="sit-sub">
              {anyPlan
                ? `Je plannen halen daar ${fmt.eur(saved)} per jaar van terug${bestPlan ? `, met ${bestPlan.label.toLowerCase()} als grootste besparing (${fmt.eur(-bestPlan.value)})` : ''}.`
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
          {s ? (
            <div className="stat-block">
              <span className="kpi-label">Oude contract · eindafrekening</span>
              <span className={`kpi-value ${s.saldo <= 0 ? 'good' : 'bad'}`}>
                {fmt.eur(Math.abs(s.saldo))} <small className="kpi-unit">{s.saldo <= 0 ? 'terug' : 'bijbetalen'}</small>
              </span>
              <Rich as="span" className="kpi-sub">
                {s.eindstand ? `verwacht, uit je meterstanden op ${datum(s.tot)}.` : 'verwacht volgens het model; de meterstand op de einddatum ontbreekt.'}
              </Rich>
              <button type="button" className="link-btn" onClick={() => p.onTab('gegevens')}>
                Bekijk de opbouw
              </button>
            </div>
          ) : (
            <div className="stat-block">
              <span className="kpi-label">2026 · met saldering</span>
              <span className="kpi-value">{fmt.eurTerug(p.before)}</span>
              <Rich as="span" className="kpi-sub">met het oude vaste contract en hetzelfde verbruik.</Rich>
            </div>
          )}
          <div className="stat-block">
            <span className="kpi-label">Nu · zonder plannen</span>
            <span className="kpi-value">
              {fmt.eur(p.now)} <small className="kpi-unit">per jaar</small>
            </span>
            <Rich as="span" className="kpi-sub">
              Je voorschot is {fmt.eur2(KEUZE.voorschotPerMaand)} per maand, {fmt.eur(voorschot)} per jaar: {Math.abs(tekort) < 25 ? 'ongeveer genoeg' : `${fmt.eur(Math.abs(tekort))} te ${tekort > 0 ? 'weinig' : 'veel'}`}.
            </Rich>
          </div>
          <div className="stat-block highlight">
            <span className="kpi-label">Straks · met jouw plannen</span>
            {anyPlan ? (
              <span className="kpi-value good">
                {fmt.eur(Math.abs(p.withPlans))} <small className="kpi-unit">{p.withPlans < 0 ? 'terug per jaar' : 'per jaar'}</small>
              </span>
            ) : (
              <span className="kpi-value empty">Kies een plan</span>
            )}
            <Rich as="span" className="kpi-sub">
              {anyPlan
                ? `${fmt.eur(saved)} per jaar minder dan nu, over een heel jaar met die plannen.`
                : 'Zet hieronder een plan aan (airco, apparaten overdag, thuisbatterij) en zie wat het oplevert.'}
            </Rich>
          </div>
        </div>
      </section>

      <Card
        title="Van saldering naar straks"
        subtitle="Wat het einde van de saldering met je jaarlijkse stroomkosten doet, en wat elk plan terugwint."
        className="span-2"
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

      {p.keuzeContract && <WinterRiskCard contract={p.keuzeContract} />}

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
