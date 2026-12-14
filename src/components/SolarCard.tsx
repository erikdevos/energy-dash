import { useCallback, useMemo } from 'react';
import { api, type HistoryResponse, type LiveReading, type MaandData, type SolarData } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { fmt } from './charts/scale';
import type { Tab } from './overview/Overview';
import '../styles/solar.css';

/*
 * Zonnepanelen op de NU-pagina: alleen wat je in één blik wilt weten. Hoeveel wekt het dak nu op,
 * en hoe staat de dag, de maand en het jaar ervoor. De rest staat op de pagina Zonnepanelen.
 * Met een SolarEdge-sleutel is de opwek van de omvormer leidend; zonder valt de kaart terug op
 * de teruglevering die de P1-meter ziet.
 */

const TZ = 'Europe/Amsterdam';
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

const dayKey = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: TZ });
const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

interface Sum {
  kwh: number;
  /** alle dagen in de periode hebben een meting */
  complete: boolean;
}

function sumDays(byDay: Map<string, number>, from: string, till: string): Sum {
  let kwh = 0;
  let n = 0;
  let have = 0;
  for (let k = from; k <= till; k = addDays(k, 1)) {
    n++;
    const v = byDay.get(k);
    if (v !== undefined) {
      kwh += v;
      have++;
    }
  }
  return { kwh, complete: n > 0 && have === n };
}

/** Verschil als korte chip: "+12%" met een pijl, of niets als er te weinig is om mee te vergelijken. */
function Chip({ now, vs, label }: { now: number | null; vs: number | null; label: string }) {
  if (now === null || vs === null || vs < 0.5) return <span className="sun-chip is-empty">{label}</span>;
  const pct = Math.round((now / vs - 1) * 100);
  const tone = pct > 2 ? 'up' : pct < -2 ? 'down' : 'flat';
  return (
    <span className={`sun-chip is-${tone}`}>
      <span aria-hidden="true">{tone === 'up' ? '▲' : tone === 'down' ? '▼' : '●'}</span> {pct >= 0 ? '+' : '−'}
      {Math.abs(pct)}% <span className="sun-chip-sub">{label}</span>
    </span>
  );
}

/** Zonnering: hoe hard de panelen werken ten opzichte van wat ze maximaal kunnen. */
export function SunRing({ kw, kwp }: { kw: number; kwp: number }) {
  const R = 64;
  const C = 2 * Math.PI * R;
  const frac = Math.max(0, Math.min(1, kwp > 0 ? kw / kwp : 0));
  const active = kw > 0.02;
  return (
    <div className={`sun-ring ${active ? 'is-active' : ''}`}>
      <svg viewBox="0 0 160 160" role="img" aria-label={`Nu ${fmt.one(kw)} kW van maximaal ${fmt.one(kwp)} kWp`}>
        <defs>
          <linearGradient id="sun-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffc933" />
            <stop offset="100%" stopColor="#f07a1c" />
          </linearGradient>
        </defs>
        {active && <circle className="sun-glow" cx="80" cy="80" r="50" fill="url(#sun-grad)" />}
        <circle cx="80" cy="80" r={R} className="sun-track" />
        <circle
          cx="80"
          cy="80"
          r={R}
          className="sun-arc"
          stroke="url(#sun-grad)"
          strokeDasharray={`${C * frac} ${C}`}
          transform="rotate(-90 80 80)"
        />
      </svg>
      <div className="sun-ring-text">
        <strong>{fmt.one(kw)}</strong>
        <span>kW nu</span>
      </div>
    </div>
  );
}

interface Props {
  live: { data: LiveReading | null; error: string | null };
  maanden: MaandData | null;
  /** piekvermogen van de installatie in kWp */
  kwp: number;
  onTab: (t: Tab) => void;
}

export function SolarCard({ live, maanden, kwp, onTab }: Props) {
  const now = useNow(60_000);
  const fetchHistory = useCallback(() => api.history(75, 1440), []);
  const hist = usePoll<HistoryResponse>(fetchHistory, 60_000);
  const fetchSolar = useCallback(() => api.solar(), []);
  const sol = usePoll<SolarData>(fetchSolar, 5 * 60_000);
  const solar = sol.data?.configured && sol.data.days && sol.data.months ? sol.data : null;
  const r = live.data;

  const calc = useMemo(() => {
    if (!hist.data) return null;
    const expByDay = new Map<string, number>();
    for (const b of hist.data.buckets) expByDay.set(dayKey(Date.parse(b.t)), b.exp);
    const today = dayKey(now);
    // Met SolarEdge is de opwek leidend; zonder gebruiken we de teruglevering.
    let byDay = expByDay;
    if (solar) {
      byDay = new Map(solar.days?.map((x) => [x.d, x.kwh]));
      if (solar.dayKwh !== undefined) byDay.set(today, Math.max(solar.dayKwh, byDay.get(today) ?? 0));
    }

    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const d = Number(today.slice(8, 10));

    const vandaag = byDay.get(today) ?? null;
    const gisteren = byDay.get(addDays(today, -1)) ?? null;

    const monthStart = `${today.slice(0, 7)}-01`;
    const mtd = sumDays(byDay, monthStart, today);
    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prevStart = `${prevY}-${String(prevM).padStart(2, '0')}-01`;
    const prevEnd = addDays(prevStart, Math.min(d, daysInMonth(prevY, prevM)) - 1);
    const mtdVorige = sumDays(byDay, prevStart, prevEnd);

    // Maandtotalen per jaar: Greenchoice/SolarEdge waar bekend, anders (of lopende maand) de eigen meting.
    const gc = solar ? new Map((solar.months ?? []).map((x) => [x.m, x.kwh])) : new Map((maanden?.maanden ?? []).map((x) => [x.maand, x.teruglevering]));
    const monthTotal = (year: number, month: number): number | null => {
      const key = `${year}-${String(month).padStart(2, '0')}`;
      const lopend = year === y && month === m;
      if (!lopend && gc.has(key)) return gc.get(key) ?? null;
      const s = sumDays(byDay, `${key}-01`, lopend ? today : `${key}-${String(daysInMonth(year, month)).padStart(2, '0')}`);
      return s.complete ? s.kwh : null;
    };

    // Jaar tot nu, tegenover dezelfde periode vorig jaar (de lopende maand naar rato van de dagen).
    let ytd: number | null = 0;
    let ytdVorig: number | null = 0;
    for (let i = 1; i <= m; i++) {
      const c = monthTotal(y, i);
      const p = monthTotal(y - 1, i);
      ytd = ytd === null || c === null ? null : ytd + c;
      const pPart = p === null ? null : i === m ? (p * d) / daysInMonth(y, m) : p;
      ytdVorig = ytdVorig === null || pPart === null ? null : ytdVorig + pPart;
    }

    const week = Array.from({ length: 14 }, (_, i) => {
      const d = addDays(today, i - 13);
      return { d, kwh: byDay.get(d) ?? null };
    });
    return { y, m, week, vandaag, gisteren, mtd, mtdVorige, ytd, ytdVorig, prevMonth: MONTHS[(m + 10) % 12] };
  }, [hist.data, maanden, now, solar]);

  const exportW = r?.exportW ?? 0;
  const vandaag = calc?.vandaag ?? (solar ? null : (r?.today.exp ?? null));
  const nowKw = (solar ? (solar.nowW ?? 0) : exportW) / 1000;
  const caption = solar
    ? nowKw > 0.02
      ? exportW > 50
        ? `${fmt.one(exportW / 1000)} kW gaat terug het net op`
        : 'alles gaat direct je huis in'
      : 'de zon staat uit'
    : exportW > 0
      ? 'terug aan het net'
      : 'geen overschot';

  return (
    <Card
      className="sun-card"
      title="Zonnepanelen"
      subtitle={solar ? 'Opwek van de omvormer, vergeleken met dezelfde periode eerder' : 'Teruglevering aan het net (de omvormer zelf wordt niet gemeten)'}
      actions={
        <button type="button" className="ghost-btn" onClick={() => onTab('zonnepanelen')}>
          Alles over je zonnepanelen
        </button>
      }
    >
      <div className="sun-hero">
        <div className="sun-now">
          <SunRing kw={nowKw} kwp={kwp} />
          <span className="sun-caption">{caption}</span>
        </div>
        <div className="sun-tiles">
          <div className="sun-tile">
            <span className="sun-tile-label">Vandaag</span>
            <span className="sun-tile-value">{vandaag === null ? '–' : fmt.kwh(vandaag)}</span>
            <Chip now={vandaag} vs={calc?.gisteren ?? null} label="gisteren" />
          </div>
          <div className="sun-tile">
            <span className="sun-tile-label">Deze maand</span>
            <span className="sun-tile-value">{calc ? fmt.kwh(calc.mtd.kwh) : '–'}</span>
            <Chip now={calc?.mtd.kwh ?? null} vs={calc?.mtdVorige.complete ? calc.mtdVorige.kwh : null} label={calc?.prevMonth ?? 'vorige maand'} />
          </div>
          <div className="sun-tile">
            <span className="sun-tile-label">{calc ? `${calc.y} tot nu` : 'Dit jaar'}</span>
            <span className="sun-tile-value">{calc && calc.ytd !== null ? fmt.kwh(calc.ytd) : '–'}</span>
            <Chip now={calc?.ytd ?? null} vs={calc?.ytdVorig ?? null} label={calc ? String(calc.y - 1) : 'vorig jaar'} />
          </div>
        </div>
      </div>
      {calc && (
        <div className="sun-week">
          <span className="sun-week-title">Laatste 14 dagen</span>
          <div className="sun-week-bars">
            {calc.week.map((w, i) => {
              const max = Math.max(1, ...calc.week.map((x) => x.kwh ?? 0));
              const last = i === calc.week.length - 1;
              return (
                <div key={w.d} className={`sun-bar ${last ? 'is-today' : ''}`} title={`${new Date(`${w.d}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}: ${w.kwh === null ? 'geen meting' : fmt.kwh(w.kwh)}`}>
                  <i style={{ height: `${w.kwh === null ? 0 : Math.max(4, (w.kwh / max) * 100)}%` }} />
                  <span>{new Date(`${w.d}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'narrow', timeZone: 'UTC' })}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {sol.data?.error && <p className="stat-note">SolarEdge: {sol.data.error}</p>}
      {sol.data?.connectUrl && (
        <p className="stat-note">
          <a href={sol.data.connectUrl}>Geef toestemming bij SolarEdge</a> (eenmalig, met je gewone SolarEdge-login).
        </p>
      )}
    </Card>
  );
}
