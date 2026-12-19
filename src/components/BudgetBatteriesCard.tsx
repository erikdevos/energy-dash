import { useMemo, useState } from 'react';
import { batteryOptions } from '../model/goal';
import { BATTERIJEN, BATTERIJ_RENDEMENT, BATTERIJ_STAND } from '../model/batteries';
import { priceLabel, type ContractPreset } from '../model/defaults';
import type { Scenario, YearData } from '../model/types';
import { Card } from './Card';
import { fmt } from './charts/scale';
import { Segmented } from './controls';
import { Rich } from './Rich';

interface Props {
  start: Scenario;
  planned: Scenario;
  preset: ContractPreset;
  data: YearData;
  basis: 'nu' | 'plannen';
  onBasis: (b: 'nu' | 'plannen') => void;
}

type Aansluiting = 'stopcontact' | 'groep';

const RENDEMENT = BATTERIJ_RENDEMENT;

const nl = (v: number, d = 1) => v.toFixed(d).replace('.', ',');

/** Populaire budgetbatterijen naast elkaar, doorgerekend op jouw situatie. */
export function BudgetBatteriesCard({ start, planned, preset, data, basis, onBasis }: Props) {
  const [aansluiting, setAansluiting] = useState<Aansluiting>('stopcontact');

  const flat = useMemo(
    () =>
      BATTERIJEN.flatMap((m) =>
        m.configs.map((c) => ({ model: m, config: c, kw: aansluiting === 'groep' && m.kwGroep ? m.kwGroep : m.kwStopcontact })),
      ),
    [aansluiting],
  );
  const results = useMemo(
    () => batteryOptions(start, planned, preset, data, flat.map((f) => ({ kwh: f.config.bruikbaar ?? f.config.kwh, kw: f.kw, rendement: RENDEMENT }))),
    [start, planned, preset, data, flat],
  );

  const saving = (i: number) => (basis === 'nu' ? results[i].savingNow : results[i].savingPlanned);
  const best = Math.max(1, ...results.map((_, i) => saving(i)));

  return (
    <Card
      title="Budgetbatterijen vergeleken"
      subtitle={`Marstek, Zendure en Anker op jouw situatie met Zonneplan dynamisch. Prijzen en specificaties: stand ${BATTERIJ_STAND}.`}
      className="span-2"
      actions={
        <Segmented
          value={basis}
          options={[
            { value: 'plannen', label: 'Na overige maatregelen' },
            { value: 'nu', label: 'Zoals nu' },
          ]}
          onChange={onBasis}
        />
      }
    >
      <div className="termijn-line">
        <Segmented
          label="Aansluiting"
          value={aansluiting}
          options={[
            { value: 'stopcontact', label: 'Stopcontact (0,8 kW)' },
            { value: 'groep', label: 'Eigen groep / installateur' },
          ]}
          onChange={setAansluiting}
        />
        <Rich as="span" className="hint">
          Met een eigen groep levert een batterij meer vermogen, maar dat vraagt een installateur. Bij modellen zonder bekend hoger vermogen blijft het 0,8 kW.
        </Rich>
      </div>

      <div className="supplier-list" role="list">
        {BATTERIJEN.map((m) => (
          <div key={m.id} className="supplier" role="listitem">
            <div className="supplier-row battery-row">
              <span className="supplier-name">
                <strong>{m.merk} {m.model}</strong>
                <Rich as="span" className="supplier-sub">{m.opmerking}</Rich>
              </span>
            </div>
            {m.configs.map((c) => {
              const i = flat.findIndex((f) => f.config === c);
              const s = saving(i);
              const years = c.prijs !== null && s > 0 ? c.prijs / s : null;
              return (
                <div key={c.label} className="supplier-row battery-row" title={c.prijsNoot}>
                  <span className="supplier-name">
                    <strong>{c.label}, {nl(c.kwh, c.kwh % 1 === 0 ? 0 : 2)} kWh{c.bruikbaar ? ` (${nl(c.bruikbaar)} bruikbaar)` : ''}</strong>
                    <Rich as="span" className="supplier-sub">
                      {nl(flat[i].kw)} kW, {c.prijs !== null ? `${fmt.eur(c.prijs)} (${fmt.eur(c.prijs / c.kwh)} per kWh)` : 'prijs onbekend'}
                    </Rich>
                  </span>
                  <span className="supplier-track" aria-hidden="true">
                    <span className="supplier-bar dynamisch" style={{ width: `${(Math.max(0, s) / best) * 100}%` }} />
                  </span>
                  <span className="supplier-total">
                    <strong>{fmt.eur(s)} per jaar</strong>
                    <Rich as="span" className="supplier-sub">
                      {years !== null ? `terugverdiend in ${nl(years)} jaar` : c.prijs === null ? 'geen prijs voor terugverdientijd' : 'verdient zich niet terug'}
                    </Rich>
                  </span>
                </div>
              );
            })}
            <Rich as="p" className="hint">
              Bron: <a href={m.bron} target="_blank" rel="noreferrer">{new URL(m.bron).hostname}</a>. {m.configs.map((c) => `${c.label}: ${c.prijsNoot}`).join('; ')}.
            </Rich>
          </div>
        ))}
      </div>

      <Rich as="p" className="hint">
        De besparing is een model met perfecte aansturing op uurprijs en zon, een rendement van {Math.round(RENDEMENT * 100)}% (aanname) en de beursprijzen van {priceLabel(data.priceYear)}.
        Voor vergelijkbaarheid is overal hetzelfde vermogen gebruikt dat bij de gekozen aansluiting hoort. Een batterij die op de P1-meter stuurt, doet vooral zelfverbruik en haalt daardoor minder.
        Prijzen zijn vaak actieprijzen of komen uit een Belgische shop; BTW en abonnementskosten van de app zijn niet overal bevestigd. Levensduur en achteruitgang van de capaciteit
        zijn niet meegerekend. Meer dan 0,8 kW op een gewoon stopcontact vraagt een installateur. De Zonnebonus van Zonneplan geldt niet voor stroom uit een thuisbatterij; het model houdt daar geen rekening mee.
      </Rich>
    </Card>
  );
}
