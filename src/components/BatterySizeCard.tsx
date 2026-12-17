import { useMemo, useState } from 'react';
import { api, type MeterDagen } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { batteryOptions } from '../model/goal';
import type { ContractPreset } from '../model/defaults';
import type { Scenario, YearData } from '../model/types';
import { Card } from './Card';
import { fmt } from './charts/scale';
import { Segmented } from './controls';
import { Rich } from './Rich';

/*
 * Hoe groot moet de batterij zijn? Twee kijkrichtingen naast elkaar:
 *  - het model: wat een batterij van deze grootte per jaar bespaart met Zonneplan dynamisch in 2027;
 *  - je eigen metingen: hoeveel kWh een batterij van deze grootte in het afgelopen jaar had kunnen verplaatsen van
 *    overdag (overschot) naar 's avonds en 's nachts (afname), per dag gerekend.
 * Het draait om de laatste kolom: wat levert een extra kWh capaciteit op, en hoe lang duurt het voor die extra kWh zich terugbetaalt.
 */

const SIZES = [2.5, 5, 7.5, 10, 15];
const KW_OPTIONS = ['0.8', '2.5', '5'] as const;
type Kw = (typeof KW_OPTIONS)[number];
const RENDEMENT = 0.85;
/** bruikbaar deel van de capaciteit (diepte van ontlading) */
const BRUIKBAAR = 0.9;
const BATTERY_LIFE = 15;
/** startwaarde: de Marstek Venus E 3.0 van 5,12 kWh voor € 1.099 */
const DEFAULT_PRICE_PER_KWH = 215;

interface Props {
  start: Scenario;
  planned: Scenario;
  preset: ContractPreset;
  data: YearData;
  basis: 'nu' | 'plannen';
}

/** kWh die een batterij in de laatste 365 dagen per dag had kunnen verplaatsen van overschot naar afname. */
function shifted(meter: MeterDagen | null, kwh: number): number | null {
  const days = (meter?.days ?? []).slice(-365);
  if (days.length < 300) return null;
  let total = 0;
  for (const d of days) {
    const afname = d.afnameNormaal + d.afnameDal;
    const terug = d.terugNormaal + d.terugDal;
    total += Math.min(Math.min(kwh * BRUIKBAAR, terug) * RENDEMENT, afname);
  }
  return total;
}

const nl = (v: number, d = 1) => v.toFixed(d).replace('.', ',');

export function BatterySizeCard({ start, planned, preset, data, basis }: Props) {
  const [kw, setKw] = useState<Kw>('2.5');
  const [perKwh, setPerKwh] = useState(DEFAULT_PRICE_PER_KWH);
  const { data: meter } = usePoll(api.meterDagen, 30 * 60_000);

  const model = useMemo(
    () => batteryOptions(start, planned, preset, data, SIZES.map((s) => ({ kwh: s, kw: Number(kw), rendement: RENDEMENT }))),
    [start, planned, preset, data, kw],
  );
  const rows = SIZES.map((size, i) => {
    const saving = Math.max(0, basis === 'nu' ? model[i].savingNow : model[i].savingPlanned);
    const prev = i > 0 ? Math.max(0, basis === 'nu' ? model[i - 1].savingNow : model[i - 1].savingPlanned) : 0;
    const dk = size - (i > 0 ? SIZES[i - 1] : 0);
    const perExtra = (saving - prev) / dk;
    return {
      size,
      saving,
      shifted: shifted(meter ?? null, size),
      perExtra,
      years: perExtra > 0 ? perKwh / perExtra : null,
    };
  });
  const goodRows = rows.filter((r) => r.years !== null && r.years <= BATTERY_LIFE);
  const sweet = goodRows.length ? goodRows[goodRows.length - 1] : null;

  return (
    <Card
      title="Eén of twee batterijen? Wat een extra kWh oplevert"
      subtitle="Per grootte: wat het model bespaart, wat je eigen metingen laten zien, en of de volgende kWh zich nog terugbetaalt."
      className="span-2"
    >
      <div className="termijn-line">
        <Segmented
          label="Vermogen"
          value={kw}
          options={[
            { value: '0.8', label: '0,8 kW (stopcontact)' },
            { value: '2.5', label: '2,5 kW (eigen groep)' },
            { value: '5', label: '5 kW' },
          ]}
          onChange={setKw}
        />
        <label className="app-field">
          <span className="k">Prijs per kWh capaciteit</span>
          <input type="number" min={50} max={1500} step={25} value={perKwh} onChange={(e) => setPerKwh(Math.max(1, Number(e.target.value)))} />
        </label>
        <Rich as="span" className="hint">
          Startwaarde {fmt.eur(DEFAULT_PRICE_PER_KWH)}: een Marstek Venus E 3.0 van 5,12 kWh voor € 1.099. Vul de prijs uit je offerte in.
        </Rich>
      </div>

      {sweet && (
        <p className="fit-summary">
          Bij {fmt.eur(perKwh)} per kWh en {nl(Number(kw))} kW betaalt een batterij tot {nl(sweet.size, sweet.size % 1 ? 1 : 0)} kWh zich binnen {BATTERY_LIFE} jaar terug. Wat daarboven komt, niet meer.
        </p>
      )}
      {!sweet && <p className="fit-summary warn">Bij deze prijs betaalt zelfs de eerste kWh zich niet binnen {BATTERY_LIFE} jaar terug.</p>}

      <table className="data-table">
        <thead>
          <tr>
            <th>Grootte</th>
            <th>Besparing model</th>
            <th>Verplaatst in jouw metingen</th>
            <th>Elke extra kWh levert</th>
            <th>Extra kWh terugverdiend in</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.size}>
              <td>
                <strong>{nl(r.size, r.size % 1 ? 1 : 0)} kWh</strong>
              </td>
              <td>
                {fmt.eur(r.saving)} per jaar
              </td>
              <td>{r.shifted === null ? 'te weinig data' : `${fmt.int(Math.round(r.shifted))} kWh per jaar`}</td>
              <td>{r.perExtra > 0 ? `${fmt.eur(r.perExtra)} per jaar` : 'niets meer'}</td>
              <td>
                {r.years === null ? (
                  'nooit'
                ) : (
                  <>
                    {nl(r.years)} jaar {r.years > BATTERY_LIFE && <span className="pill pill-warn">langer dan de levensduur</span>}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Rich as="p" className="hint">
        De rij toont telkens de grootte van de batterij zelf. "Elke extra kWh" is het verschil met de rij erboven, gedeeld door de extra kWh: de eerste rij is dus een gemiddelde over de hele batterij, de rijen daaronder alleen over de uitbreiding. De metingen rekenen
        per dag: de batterij laadt uit je overschot van die dag (bruikbaar {fmt.pct(BRUIKBAAR)}, rendement {fmt.pct(RENDEMENT)}) en levert terug op je afname van dezelfde dag. Dat zegt niets over euro's en is een bovengrens, omdat het uur niet is meegenomen.
        Het model rekent wel met uurprijzen (beursprijzen 2025) en perfecte aansturing; zie de aannames bij de kaart hierboven. Levensduur en afname van de capaciteit zijn niet meegerekend.
      </Rich>
    </Card>
  );
}
