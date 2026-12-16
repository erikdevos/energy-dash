import { calendarFor, HOURS } from '../model/calendar';
import { notaTotals, type CalibrationTarget } from '../model/calibrate';
import { isDal } from '../model/simulate';
import type { Outcome } from '../model/types';
import type { JaarnotaSet } from '../lib/api';
import { Card } from './Card';
import { Segmented } from './controls';
import { fmt } from './charts/scale';
import { Rich } from './Rich';

interface Props {
  set: JaarnotaSet;
  /** model per nota, doorgerekend met de tarieven en het regime van die nota */
  models: Outcome[];
  priceYear: number;
  dalVanafUur: number;
  targets: CalibrationTarget[];
  targetId: string;
  onTarget: (id: string) => void;
  /** aantal of vermogen panelen gewijzigd t.o.v. het startpunt */
  panelsChanged: boolean;
  onRecalibrate: () => void;
}

function dalShares(o: Outcome, year: number, dalVanafUur: number) {
  const cal = calendarFor(year);
  let imp = 0;
  let exp = 0;
  for (let i = 0; i < HOURS; i++) {
    if (!isDal(cal, i, dalVanafUur)) continue;
    imp += o.sim.imp[i];
    exp += o.sim.exp[i];
  }
  return { imp: o.totals.imp ? imp / o.totals.imp : 0, exp: o.totals.exp ? exp / o.totals.exp : 0 };
}

/** afwijking van meer dan 2% (afname, teruglevering) of 3 procentpunt (dal-aandeel) telt als "wijkt af" */
const relOff = (nota: number, model: number) => nota > 0 && Math.abs(model - nota) / nota > 0.02;
const ptOff = (nota: number, model: number) => Math.abs(model - nota) > 0.03;

export function JaarnotasPanel({ set, models, priceYear, dalVanafUur, targets, targetId, onTarget, panelsChanged, onRecalibrate }: Props) {
  const rows: Array<{ label: string; nota: (k: number) => string; model: (k: number) => string; hint?: string; off?: (k: number) => boolean }> = [
    {
      label: 'Afname van het net',
      nota: (k) => fmt.kwh(notaTotals(set.notas[k]).imp),
      model: (k) => fmt.kwh(models[k].totals.imp),
      off: (k) => relOff(notaTotals(set.notas[k]).imp, models[k].totals.imp),
    },
    {
      label: 'Teruglevering',
      nota: (k) => fmt.kwh(notaTotals(set.notas[k]).exp),
      model: (k) => fmt.kwh(models[k].totals.exp),
      off: (k) => relOff(notaTotals(set.notas[k]).exp, models[k].totals.exp),
    },
    {
      label: 'Opwek zonnepanelen',
      nota: (k) => (set.notas[k].opwekOmvormer ? fmt.kwh(set.notas[k].opwekOmvormer!) : 'niet op nota'),
      model: (k) => `${fmt.kwh(models[k].totals.pv)}${set.notas[k].opwekOmvormer ? '' : ' (geschat)'}`,
    },
    { label: 'Verbruik in huis', nota: () => 'afgeleid', model: (k) => fmt.kwh(models[k].totals.load) },
    {
      label: 'Dal-aandeel afname',
      nota: (k) => fmt.pct(notaTotals(set.notas[k]).dalShareImp),
      model: (k) => fmt.pct(dalShares(models[k], priceYear, dalVanafUur).imp),
      off: (k) => ptOff(notaTotals(set.notas[k]).dalShareImp, dalShares(models[k], priceYear, dalVanafUur).imp),
    },
    {
      label: 'Dal-aandeel teruglevering',
      nota: (k) => fmt.pct(notaTotals(set.notas[k]).dalShareExp),
      model: (k) => fmt.pct(dalShares(models[k], priceYear, dalVanafUur).exp),
      off: (k) => ptOff(notaTotals(set.notas[k]).dalShareExp, dalShares(models[k], priceYear, dalVanafUur).exp),
    },
    { label: 'Notabedrag (incl. BTW)', nota: (k) => fmt.eur2Terug(set.notas[k].bedragen.totaal), model: (k) => fmt.eur2Terug(models[k].total) },
  ];

  // wat zegt de vergelijking? Alleen genoemd wat uit de data volgt.
  const flowOff = set.notas.some((_, k) => relOff(notaTotals(set.notas[k]).imp, models[k].totals.imp) || relOff(notaTotals(set.notas[k]).exp, models[k].totals.exp));
  const gapOf = (pick: (nt: ReturnType<typeof notaTotals>, ms: ReturnType<typeof dalShares>) => number) =>
    set.notas.map((_, k) => pick(notaTotals(set.notas[k]), dalShares(models[k], priceYear, dalVanafUur))).reduce((m, g) => (Math.abs(g) > Math.abs(m) ? g : m), 0);
  const dalImpGap = gapOf((nt, ms) => ms.imp - nt.dalShareImp);
  const dalExpGap = gapOf((nt, ms) => ms.exp - nt.dalShareExp);
  const dalOff = Math.abs(dalImpGap) > 0.03 || Math.abs(dalExpGap) > 0.03;
  const pp = (g: number) => Math.round(Math.abs(g) * 100);
  const dalParts = [
    Math.abs(dalImpGap) > 0.03 && `${dalImpGap > 0 ? 'meer' : 'minder'} afname in het dal (tot ${pp(dalImpGap)} procentpunt)`,
    Math.abs(dalExpGap) > 0.03 && `${dalExpGap > 0 ? 'meer' : 'minder'} teruglevering in het dal (tot ${pp(dalExpGap)} procentpunt)`,
  ].filter(Boolean);
  const activeTarget = targets.find((t) => t.id === targetId);
  const targetNote = activeTarget
    ? activeTarget.detail ??
      (activeTarget.id === 'gemiddeld' ? "Het gemiddelde van de jaarnota's in de tabel." : "Totalen van deze jaarnota, zoals in de tabel.")
    : '';

  return (
    <Card
      title="Afstemming op je metingen"
      subtitle={
        <>
          {set.mock && <span className="pill pill-warn">Mock-data</span>} {set.leverancier}
          {set.netbeheerder && ` · ${set.netbeheerder}`}
          {set.aansluiting && ` · ${set.aansluiting}`}
          {set.locatie && ` · ${set.locatie.plaats}`}
        </>
      }
      className="span-2"
      actions={
        panelsChanged ? (
          <button type="button" className="primary-btn" onClick={onRecalibrate} title="Gebruik aantal en vermogen panelen uit je huidige instellingen">
            Opnieuw afstemmen met deze panelen
          </button>
        ) : undefined
      }
    >
      <Segmented
        label="Startpunt afstemmen op"
        value={targetId}
        options={targets.map((t) => ({ value: t.id, label: t.label }))}
        onChange={onTarget}
      />
      {targetNote && <p className="fit-target">{targetNote}</p>}
      <p className={`fit-summary ${flowOff || dalOff ? 'warn' : ''}`}>
        {flowOff ? 'Afname of teruglevering wijkt meer dan 2% af van de nota. ' : 'Afname en teruglevering kloppen binnen 2% met de nota. '}
        {dalOff
          ? `Het dal-aandeel wijkt af: het model heeft ${dalParts.join(' en ')} dan de nota.`
          : 'Ook het dal-aandeel komt overeen.'}
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Post</th>
              {set.notas.map((n) => (
                <th key={n.label} colSpan={2}>
                  {n.label}
                </th>
              ))}
            </tr>
            <tr>
              <th />
              {set.notas.map((n) => (
                <FragmentHead key={n.label} />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                {set.notas.map((n, k) => (
                  <NotaCells key={n.label} nota={r.nota(k)} model={r.model(k)} off={r.off?.(k) ?? false} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="lev-notes">
        <summary>Hoe werkt de afstemming?</summary>
        <Rich as="p" className="hint">
          Met "Maanden …" kloppen de jaartotalen van dat kalenderjaar exact, en bepaalt het seizoenspatroon welk deel van je
          verbruik verwarming is. Dat is de beste basis. Per nota stemt het model opwek en verbruik zo af dat afname én teruglevering
          kloppen. De opwek staat niet op de nota, dus die is geschat uit de verhouding tussen afname en teruglevering. Heb je de
          jaaropbrengst van je omvormer? Zet hem als <code>opwekOmvormer</code> in <code>data/jaarnotas.json</code>, dan wordt de schatting een meting.
        </Rich>
        {dalImpGap > 0.03 && (
          <Rich as="p" className="hint">
            Het dal-aandeel van het model is hoger dan op de nota. Dan draait in het echt meer verbruik overdag op werkdagen, bijvoorbeeld
            de warmtepomp of de boiler. Onder saldering maakt dat niets uit, zonder saldering wel.
          </Rich>
        )}
      </details>
    </Card>
  );
}

function FragmentHead() {
  return (
    <>
      <th>Nota</th>
      <th>Model</th>
    </>
  );
}

function NotaCells({ nota, model, off }: { nota: string; model: string; off: boolean }) {
  return (
    <>
      <td>{nota}</td>
      <td className={off ? 'off' : undefined}>{model}</td>
    </>
  );
}
