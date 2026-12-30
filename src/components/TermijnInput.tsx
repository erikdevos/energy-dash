import { useState } from 'react';

export function TermijnInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string) => {
    const v = Number(raw.replace(',', '.'));
    if (Number.isFinite(v) && v >= 0) onChange(Math.round(v * 100) / 100);
    setDraft(null);
  };
  return (
    <span className="termijn-input">
      <button type="button" className="icon-btn" onClick={() => onChange(Math.max(0, value - 5))} aria-label="Termijnbedrag 5 euro lager">
        −
      </button>
      <span className="euro">€</span>
      <input
        className="num-input"
        inputMode="decimal"
        aria-label="Termijnbedrag per maand"
        value={draft ?? String(value).replace('.', ',')}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <button type="button" className="icon-btn" onClick={() => onChange(value + 5)} aria-label="Termijnbedrag 5 euro hoger">
        +
      </button>
    </span>
  );
}
