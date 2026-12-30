import { useCallback, useMemo, useState } from 'react';
import { loadMaandData, MAANDEN } from '../lib/maandData';
import { usePoll } from '../lib/usePoll';
import { KEUZE } from '../model/defaults';
import { maandKosten } from '../model/maandkosten';
import { gemetenDagen, jaarKosten, perSeizoen, type Maat } from '../model/seizoenen';
import type { Scenario } from '../model/types';
import { Card } from './Card';
import { Segmented } from './controls';
import { fmt } from './charts/scale';
import '../styles/seizoenen.css';

const MATEN: Array<{ value: Maat; label: string }> = [
  { value: 'afname', label: 'Afname' },
  { value: 'huis', label: 'Huisverbruik' },
  { value: 'opwek', label: 'Opwek' },
  { value: 'terug', label: 'Teruglevering' },
];
const datum = (md: string) => new Date(`2025-${md}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/** Je jaren naast elkaar per seizoen: de grote lijn, zonder losse dagen. */
export function SeizoenenCard({ contract }: { contract: Scenario | null }) {
  const fetchAll = useCallback(() => loadMaandData(), []);
  const { data, error } = usePoll(fetchAll, 60 * 60_000);
  const [maat, setMaat] = useState<Maat>('afname');
  const m = useMemo(() => {
    if (!data) return null;
    const dagen = gemetenDagen(data.meter, data.hours, data.solar, data.through);
    const s = perSeizoen(dagen, data.through);
    const kosten = contract ? jaarKosten(dagen, maandKosten({ ...data, contract, months: MAANDEN }), s.jaren, data.through) : { jaren: [], totEnMet: null };
    return { ...s, kosten };
  }, [data, contract]);

  const title = 'Je jaren naast elkaar, per seizoen';
  if (!m || m.jaren.length < 2) {
    return (
      <Card title={title} className="span-2">
        <p className="hint">{m ? 'Voor deze kaart zijn meterstanden per dag van minstens twee jaren nodig.' : error ? `Gegevens ophalen lukt niet: ${error}` : 'Gegevens ophalen…'}</p>
      </Card>
    );
  }

  const { jaren, seizoenen, kosten } = m;
  const max = Math.max(1, ...seizoenen.flatMap((s) => s.perioden.map((p) => p.kwh[maat] ?? 0)));
  const maxKosten = Math.max(1, ...kosten.jaren.map((k) => k.totaal));
  /** het nieuwste jaar in de volle kleur, oudere jaren lichter */
  const kleur = (jaar: number) => `color-mix(in srgb, var(--series-1) ${Math.round(100 - ((jaren.length - 1 - jaren.indexOf(jaar)) / jaren.length) * 80)}%, var(--surface-1))`;
  const maatLabel = MATEN.find((x) => x.value === maat)!.label;
  const lopend = seizoenen.find((s) => s.totEnMet);
  // alleen iets zeggen over het winterdeel als de jaarkosten duidelijk boven nul liggen
  const winterdeel = kosten.jaren.length && kosten.jaren.every((k) => k.totaal > 100) ? kosten.jaren.reduce((a, k) => a + k.winter, 0) / kosten.jaren.reduce((a, k) => a + k.totaal, 0) : null;

  const balk = (key: string, jaar: number, value: number | null, deel: number, tekst: string) => (
    <div key={key} className="szn-bar">
      <span className="szn-year">{jaar}</span>
      <span className="szn-track">{value !== null && <span className="szn-fill" style={{ width: `${Math.max(0, deel) * 100}%`, background: kleur(jaar) }} />}</span>
      <span className="szn-value">{tekst}</span>
    </div>
  );

  return (
    <Card
      title={title}
      className="span-2"
      subtitle="Gemeten kWh per seizoen. Eén afwijkende maand valt zo minder op en je ziet wat elk jaar terugkomt."
      actions={<Segmented value={maat} options={MATEN} onChange={setMaat} />}
      table={
        <table className="data-table">
          <thead>
            <tr>
              <th>{maatLabel} (kWh)</th>
              {jaren.map((j) => <th key={j}>{j}</th>)}
            </tr>
          </thead>
          <tbody>
            {seizoenen.map((s) => (
              <tr key={s.id}>
                <td>{s.label}{s.totEnMet ? ` (t/m ${datum(s.totEnMet)})` : ''}</td>
                {jaren.map((j) => {
                  const v = s.perioden.find((p) => p.jaar === j)?.kwh[maat];
                  return <td key={j}>{v === null || v === undefined ? '-' : fmt.int(v)}</td>;
                })}
              </tr>
            ))}
            {kosten.jaren.length > 0 && (
              <tr className="total-row">
                <td>Kosten per jaar{kosten.totEnMet ? ` (t/m ${datum(kosten.totEnMet)})` : ''}</td>
                {jaren.map((j) => {
                  const k = kosten.jaren.find((x) => x.jaar === j);
                  return <td key={j}>{k ? fmt.eurTerug(k.totaal) : '-'}</td>;
                })}
              </tr>
            )}
          </tbody>
        </table>
      }
    >
      <div className="szn-grid">
        {seizoenen.map((s) => (
          <section key={s.id} className="szn-group" aria-label={`${s.label}, ${maatLabel.toLowerCase()}`}>
            <h3>
              {s.label}
              {s.totEnMet && <small> t/m {datum(s.totEnMet)}</small>}
            </h3>
            {s.perioden.map((p) => {
              const v = p.kwh[maat];
              return balk(`${s.id}-${p.jaar}`, p.jaar, v, (v ?? 0) / max, v === null ? 'onbekend' : `${fmt.int(v)} kWh`);
            })}
          </section>
        ))}
      </div>
      {kosten.jaren.length > 1 && (
        <section className="szn-group szn-cost" aria-label="Kosten per jaar bij gelijke prijzen">
          <h3>
            Kosten per jaar bij {KEUZE.leverancier}, tegen de prijzen van de laatste 12 maanden
            {kosten.totEnMet && <small> t/m {datum(kosten.totEnMet)}</small>}
          </h3>
          {kosten.jaren.map((k) => balk(`k-${k.jaar}`, k.jaar, k.totaal, k.totaal / maxKosten, fmt.eurTerug(k.totaal)))}
        </section>
      )}
      <p className="hint">
        {kosten.jaren.length > 1 && 'De kosten zijn een schatting zonder saldering: elke maand telt met dezelfde prijs per kWh, dus het verschil komt alleen door verbruik en zon. '}
        {winterdeel !== null && `${winterdeel > 0.97 ? 'Vrijwel alles' : `Ongeveer ${fmt.pct(winterdeel)}`} ervan valt in november t/m maart. `}
        {lopend && `Het seizoen "${lopend.label.toLowerCase()}" loopt nog, dus daar tellen alle jaren t/m ${datum(lopend.totEnMet!)}. `}
        Perioden met te weinig metingen staan er niet bij.
      </p>
    </Card>
  );
}
