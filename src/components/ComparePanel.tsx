import { useState } from 'react';
import type { ContractPreset } from '../model/defaults';
import type { Scenario } from '../model/types';
import { Card } from './Card';
import { fmt } from './charts/scale';

export interface MatrixRow {
  preset: ContractPreset;
  zonder: number;
  met: number;
}

export interface SavedScenario {
  id: string;
  name: string;
  scenario: Scenario;
  total: number;
}

interface Props {
  rows: MatrixRow[];
  batteryLabel: string;
  current: number;
  saved: SavedScenario[];
  onApply: (preset: ContractPreset, battery: boolean) => void;
  onSave: (name: string) => void;
  onLoad: (s: SavedScenario) => void;
  onDelete: (id: string) => void;
}

export function ComparePanel({ rows, batteryLabel, current, saved, onApply, onSave, onLoad, onDelete }: Props) {
  const [name, setName] = useState('');
  const all = rows.flatMap((r) => [r.zonder, r.met]);
  const max = Math.max(...all, ...saved.map((s) => s.total), 1);
  // per jaar groeperen: 2026 kun je niet meer kiezen, dus "laagste" geldt binnen een jaar
  const yearOf = (r: MatrixRow) => r.preset.label.slice(0, 4);
  const groups: Array<{ year: string; rows: MatrixRow[]; best: number }> = [];
  for (const r of rows) {
    let g = groups.find((x) => x.year === yearOf(r));
    if (!g) groups.push((g = { year: yearOf(r), rows: [], best: Infinity }));
    g.rows.push(r);
    g.best = Math.min(g.best, r.zonder, r.met);
  }
  const groupTitle = (year: string) => (year === '2026' ? '2026: loopt af, niet meer te kiezen' : year === '2027' ? '2027: je keuze' : year);

  const cell = (preset: ContractPreset, value: number, battery: boolean, best: number) => (
    <td>
      <button
        type="button"
        className={`matrix-cell ${value === best ? 'best' : ''}`}
        onClick={() => onApply(preset, battery)}
        title="Zet dit scenario in de schuifjes"
      >
        <span className="matrix-bar" style={{ width: `${Math.max(0, (value / max) * 100)}%` }} aria-hidden="true" />
        <span className="matrix-value">{fmt.eurTerug(value)}</span>
        {value === best && <span className="matrix-tag">laagste</span>}
      </button>
    </td>
  );

  return (
    <Card
      title="Contracten vergeleken"
      subtitle="Voor jouw huidige huishouden (zon, verbruik, auto). Klik een vak om het over te nemen."
      className="span-2"
    >
      <div className="table-wrap">
        <table className="matrix">
          <thead>
            <tr>
              <th>Situatie</th>
              <th>Zonder batterij</th>
              <th>Met batterij ({batteryLabel})</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => [
              <tr key={`g-${g.year}`} className="matrix-group">
                <th colSpan={3} scope="colgroup">{groupTitle(g.year)}</th>
              </tr>,
              ...g.rows.map((r) => (
                <tr key={r.preset.id}>
                  <th scope="row">{r.preset.label.replace(/^\d{4}\s·\s/, '')}</th>
                  {cell(r.preset, r.zonder, false, g.best)}
                  {cell(r.preset, r.met, true, g.best)}
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>

      <div className="saved">
        <form
          className="save-row"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(name.trim() || `Scenario ${saved.length + 1}`);
            setName('');
          }}
        >
          <input
            className="text-input"
            placeholder="Naam voor huidige instellingen"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Naam voor het scenario"
          />
          <button type="submit" className="primary-btn">Bewaar ({fmt.eurTerug(current)})</button>
        </form>
        {saved.length > 0 && (
          <ul className="saved-list">
            {saved.map((s) => (
              <li key={s.id}>
                <button type="button" className="link-btn" onClick={() => onLoad(s)}>{s.name}</button>
                <span className="saved-value">{fmt.eurTerug(s.total)}</span>
                <span className={`delta-small ${s.total < current ? 'good' : s.total > current ? 'bad' : ''}`}>
                  {Math.abs(s.total - current) < 1 ? 'gelijk' : `${s.total < current ? '-' : '+'}${fmt.eur(Math.abs(s.total - current))} t.o.v. nu`}
                </span>
                <button type="button" className="icon-btn" onClick={() => onDelete(s.id)} aria-label={`Verwijder ${s.name}`}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
