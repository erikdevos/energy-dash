import { useMemo, useState } from 'react';
import { run } from '../model/costs';
import type { ContractPreset } from '../model/defaults';
import type { Scenario, Timing, YearData } from '../model/types';
import { Card } from './Card';
import { fmt } from './charts/scale';
import { Segmented, Slider } from './controls';
import { Rich } from './Rich';

interface Props {
  /** je huidige situatie: oude boiler, "na gebruik" opwarmen */
  start: Scenario;
  presets: { nu: ContractPreset; vast2027: ContractPreset; dyn2027: ContractPreset };
  data: YearData;
}

const RVO_WARMTEPOMP = 'https://www.rvo.nl/subsidies-financiering/isde/woningeigenaren/warmtepomp';

function terug(netto: number, besparing: number): string {
  if (netto <= 0) return 'direct terugverdiend';
  if (besparing <= 0) return 'verdient zich niet terug';
  const y = netto / besparing;
  return y > 30 ? 'meer dan 30 jaar' : `${y.toFixed(1).replace('.', ',')} jaar`;
}

/** Daikin Altherma M HW 200 L (EKHHE200CV37) tegenover de oude boiler: kosten, stroom, besparing en terugverdientijd. */
export function BoilerCard({ start, presets, data }: Props) {
  const [prijs, setPrijs] = useState(start.verbruik.boilerPrijs);
  const [subsidie, setSubsidie] = useState(start.verbruik.boilerSubsidie);
  const [cop, setCop] = useState(start.verbruik.boilerCop);
  const [timing, setTiming] = useState<Timing>('zon');

  const calc = useMemo(() => {
    const huidig: Scenario = { ...start, verbruik: { ...start.verbruik, boiler: 'huidig', warmwaterTiming: 'naGebruik' } };
    const daikin = (t: Timing): Scenario => ({ ...start, verbruik: { ...start.verbruik, boiler: 'warmtepomp', warmwaterTiming: t, boilerCop: cop } });
    const sumBoiler = (s: Scenario) => run(s, data).components.boiler.reduce((a, b) => a + b, 0);
    const contracts = [
      { id: 'nu', label: 'Nu, met saldering', preset: presets.nu },
      { id: 'vast2027', label: '2027, Greenchoice variabel', preset: presets.vast2027 },
      { id: 'dyn2027', label: '2027, dynamisch', preset: presets.dyn2027 },
    ];
    const rows = contracts.map((c) => {
      const base = run(c.preset.apply(huidig), data).total;
      const sun = run(c.preset.apply(daikin('zon')), data).total;
      const plain = run(c.preset.apply(daikin('naGebruik')), data).total;
      return { ...c, base, sun, plain };
    });
    return { kwhNu: sumBoiler(huidig), kwhDaikin: sumBoiler(daikin(timing)), rows };
  }, [start, presets, data, cop, timing]);

  const netto = Math.max(0, prijs - subsidie);
  const kwhSaved = calc.kwhNu - calc.kwhDaikin;
  const kiesBesparing = (r: (typeof calc.rows)[number]) => r.base - (timing === 'zon' ? r.sun : r.plain);
  const dyn = calc.rows[2];
  const sunExtra = dyn ? dyn.plain - dyn.sun : 0;

  return (
    <Card
      title="Warmtepompboiler: Daikin Altherma M HW 200 L"
      subtitle="EKHHE200CV37 in plaats van de oude boiler van 80 L. Kosten, stroomverbruik, besparing en terugverdientijd."
      className="span-2"
    >
      <div className="kpi-row">
        <div className="kpi">
          <span className="kpi-label">Stroom per jaar</span>
          <strong className="kpi-value">{fmt.kwh(calc.kwhDaikin)}</strong>
          <span className="kpi-sub">nu {fmt.kwh(calc.kwhNu)}, dus {fmt.kwh(kwhSaved)} minder ({fmt.pct(kwhSaved / Math.max(1, calc.kwhNu))})</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Netto investering</span>
          <strong className="kpi-value">{fmt.eur(netto)}</strong>
          <span className="kpi-sub">
            {fmt.eur(prijs)} richtprijs incl. installatie, min {fmt.eur(subsidie)} ISDE
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Besparing, 2027 dynamisch</span>
          <strong className="kpi-value">{dyn ? fmt.eur(kiesBesparing(dyn)) : '-'} per jaar</strong>
          <span className="kpi-sub">terugverdiend in {dyn ? terug(netto, kiesBesparing(dyn)) : '-'}</span>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Contract</th>
              <th scope="col">Kosten oude boiler</th>
              <th scope="col">Kosten Daikin</th>
              <th scope="col">Besparing per jaar</th>
              <th scope="col">Terugverdientijd</th>
            </tr>
          </thead>
          <tbody>
            {calc.rows.map((r) => {
              const withBoiler = timing === 'zon' ? r.sun : r.plain;
              const saving = r.base - withBoiler;
              return (
                <tr key={r.id}>
                  <th scope="row">{r.label}</th>
                  <td>{fmt.eur(r.base)}</td>
                  <td>{fmt.eur(withBoiler)}</td>
                  <td>{fmt.eur(saving)}</td>
                  <td>{terug(netto, saving)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Rich as="p" className="hint">
        Kosten zijn de totale stroomkosten van het huis per jaar (incl. vaste kosten en belasting), alleen de boiler verschilt. Onder saldering levert de besparing weinig meer op dan
        de lagere stroomvraag; vanaf 2027 is opwarmen op zonuren meer waard dan opwarmen op een willekeurig moment{dyn ? ` (ca. ${fmt.eur(sunExtra)} per jaar bij dynamisch)` : ''}.
      </Rich>

      <div className="controls">
        <Slider label="Prijs incl. installatie" value={prijs} min={1500} max={5000} step={50} display={fmt.eur} onChange={setPrijs} hint="Richtprijs € 2.900 tot € 3.400; vervang dit door je offerte. Lucht-kanalen naar buiten (twee gevelopeningen) staan er waarschijnlijk niet in." />
        <Slider label="ISDE-subsidie" value={subsidie} min={0} max={1500} step={25} display={fmt.eur} onChange={setSubsidie} hint="€ 725 volgens jouw bron; bevestig bij RVO of dit bedrag voor dit model geldt en wat er voor 2027 blijft." />
        <Slider label="Seizoens-COP" value={cop} min={1.8} max={3.8} step={0.1} display={(v) => v.toFixed(1).replace('.', ',')} onChange={setCop} hint="Aanname 2,8 als jaargemiddelde. Met aan- en afvoer naar buiten hangt de COP van de buitentemperatuur af: lager in de winter, hoger in de zomer. Op zonuren (middag) is het buiten het warmst. Kijk in het datablad naar de COP bij 2 en 7 °C buitenlucht en de maximale kanaallengte." />
        <Segmented
          label="Opwarmen"
          value={timing}
          options={[
            { value: 'zon', label: 'Op zonuren (slim via P1)' },
            { value: 'naGebruik', label: 'Na gebruik' },
          ]}
          onChange={setTiming}
        />
      </div>

      <Rich as="p" className="hint">
        De aansturing op zonuren (de SG-Ready-ingang, via een slim relais op een signaal van de P1-meter) vraagt een apparaat dat altijd aan staat, zoals de Pi-collector.
        Het model neemt aan dat de boiler dan in het venster 11 tot 15 uur opwarmt. De subsidie is een vast bedrag per model, zie de{' '}
        <a href={RVO_WARMTEPOMP} target="_blank" rel="noreferrer">
          RVO-pagina over warmtepompen
        </a>
        . Prijs, COP en subsidie zijn aannames tot je een offerte hebt.
      </Rich>
    </Card>
  );
}
