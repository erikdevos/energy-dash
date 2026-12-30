import { SelfUse } from './SelfUse';
import { useCallback, useMemo, useState } from 'react';
import { api, type LiveReading, type SolarData, type SolarDaysData, type SolarQuartersData } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { Segmented } from './controls';
import { Chip, SunRing } from './SolarCard';
import { fmt, niceTicks } from './charts/scale';
import '../styles/solar.css';

/*
 * Pagina Zonnepanelen, van boven naar beneden: hoe staat het ervoor (en hoe was dat vorig jaar), wat doe je met de stroom,
 * hoe verloopt een dag, en de historie per maand of per dag. Alles komt uit de dagopbrengsten van SolarEdge
 * (archief sinds de ingebruikname) en de kwartiermetingen van de laatste weken. Geen aannames of
 * schattingen: elke kleur en elk getal hier is gemeten.
 */

const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const MONTH_NAMES = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const WEEKDAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const isLeap = (y: number) => daysInMonth(y, 2) === 29;
const parse = (key: string) => ({ y: Number(key.slice(0, 4)), m: Number(key.slice(5, 7)), d: Number(key.slice(8, 10)) });
/** 0 = maandag */
const weekday = (key: string) => (new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7;
const longDate = (key: string) =>
  new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const plainDate = (key: string) =>
  new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const todayNL = (now: number) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const shortDate = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Kleur van een waarde op de zonneschaal: 0 = bijna leeg, 1 = vol zonlicht. */
const heat = (t: number) => `color-mix(in srgb, var(--sun) ${Math.round(Math.max(0, Math.min(1, t)) * 100)}%, var(--sun-empty))`;

interface YearStat {
  year: number;
  total: number;
  /** alle twaalf maanden volledig gemeten */
  complete: boolean;
}

interface MonthCell {
  kwh: number;
  /** alle dagen van de maand zijn gemeten */
  full: boolean;
}

/* ---------- opbouw van de data ---------- */

function useSolarModel(days: SolarDaysData | null) {
  return useMemo(() => {
    if (!days || days.days.length === 0) return null;
    const byDay = new Map(days.days.map((x) => [x.d, x.kwh] as const));
    const first = days.days[0].d;
    const last = days.days[days.days.length - 1].d;

    // per maand
    const months = new Map<string, { kwh: number; n: number }>();
    for (const { d, kwh } of days.days) {
      const k = d.slice(0, 7);
      const cur = months.get(k) ?? { kwh: 0, n: 0 };
      months.set(k, { kwh: cur.kwh + kwh, n: cur.n + 1 });
    }
    const monthCell = (y: number, m: number): MonthCell | null => {
      const c = months.get(`${y}-${String(m).padStart(2, '0')}`);
      return c ? { kwh: c.kwh, full: c.n >= daysInMonth(y, m) } : null;
    };

    const years = [...new Set(days.days.map((x) => Number(x.d.slice(0, 4))))].sort((a, b) => a - b);
    const yearStats: YearStat[] = years.map((year) => {
      let total = 0;
      let complete = true;
      for (let m = 1; m <= 12; m++) {
        const c = monthCell(year, m);
        if (c) total += c.kwh;
        if (!c?.full) complete = false;
      }
      return { year, total, complete };
    });

    const best = days.days.reduce((a, b) => (b.kwh > a.kwh ? b : a));
    let bestMonth: { key: string; kwh: number } | null = null;
    for (const [key, c] of months) {
      const { y, m } = parse(`${key}-01`);
      if (c.n >= daysInMonth(y, m) && (!bestMonth || c.kwh > bestMonth.kwh)) bestMonth = { key, kwh: c.kwh };
    }
    const full = yearStats.filter((y) => y.complete);
    // ook een jaar met een gat kan het beste zijn: het echte totaal ligt dan nog hoger
    const bestYear = yearStats.reduce((a, b) => (b.total > a.total ? b : a));
    const avgYear = full.length ? full.reduce((s, y) => s + y.total, 0) / full.length : null;
    const total = days.days.reduce((s, x) => s + x.kwh, 0);

    // gaten in het archief: aaneengesloten dagen zonder opbrengst tussen de eerste en de laatste meting
    const gaps: Array<{ from: string; to: string; days: number }> = [];
    const keys = days.days.map((x) => x.d);
    for (let i = 1; i < keys.length; i++) {
      const dt = (Date.parse(`${keys[i]}T12:00:00Z`) - Date.parse(`${keys[i - 1]}T12:00:00Z`)) / 86_400_000;
      if (dt > 3) {
        const from = new Date(Date.parse(`${keys[i - 1]}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const to = new Date(Date.parse(`${keys[i]}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
        gaps.push({ from, to, days: dt - 1 });
      }
    }

    // schaal van de kalender: het 98e percentiel, zodat één uitschieter de rest niet platdrukt
    const sorted = days.days.map((x) => x.kwh).sort((a, b) => a - b);
    const p98 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] || 1;

    return { byDay, first, last, monthCell, years, yearStats, best, bestMonth, bestYear, avgYear, total, p98, gaps };
  }, [days]);
}

type Model = NonNullable<ReturnType<typeof useSolarModel>>;

/* ---------- onderdelen ---------- */

/** Opbrengst over een periode; null als er dagen ontbreken, want dan is vergelijken niet eerlijk. */
function sumRange(byDay: Map<string, number>, from: string, till: string): number | null {
  let kwh = 0;
  for (let k = from; k <= till; k = addDays(k, 1)) {
    const v = byDay.get(k);
    if (v === undefined) return null;
    kwh += v;
  }
  return kwh;
}

/** Hoe staat het ervoor: nu, vandaag, en deze maand en dit jaar tegenover dezelfde dagen van vorig jaar. */
function Summary({ m, solar, kwp, panelen }: { m: Model; solar: SolarData | null; kwp: number; panelen: number }) {
  const today = todayNL(useNow(60_000));
  // vergelijken tot en met gisteren: vandaag is nog niet af
  const till = addDays(today, -1);
  const year = Number(till.slice(0, 4));
  const lastYear = (key: string) => (key.endsWith('-02-29') ? `${year - 1}-02-28` : `${year - 1}${key.slice(4)}`);
  const compare = (from: string) => ({ now: sumRange(m.byDay, from, till), vs: sumRange(m.byDay, lastYear(from), lastYear(till)) });
  const month = compare(`${till.slice(0, 7)}-01`);
  const ytd = compare(`${year}-01-01`);
  const yesterday = m.byDay.get(till) ?? null;
  const day = solar?.dayKwh ?? m.byDay.get(today) ?? null;
  const full = m.yearStats.filter((y) => y.complete).map((y) => y.year);
  const tiles = [
    { label: 'Vandaag', value: day, chip: <span className="sun-chip is-empty">{yesterday === null ? 'gisteren onbekend' : `gisteren ${fmt.kwh(yesterday)}`}</span> },
    { label: `${MONTH_NAMES[parse(till).m - 1]} t/m gisteren`, value: month.now, chip: <Chip now={month.now} vs={month.vs} label={`dan ${year - 1}`} /> },
    { label: `${year} t/m gisteren`, value: ytd.now, chip: <Chip now={ytd.now} vs={ytd.vs} label={`dan ${year - 1}`} /> },
    { label: 'Gemiddeld per jaar', value: m.avgYear, chip: <span className="sun-chip is-empty">{full.length ? `over ${full.join(' en ')}` : 'nog geen vol jaar'}</span> },
  ];
  return (
    <section className="card solar-summary">
      <SunRing kw={(solar?.nowW ?? 0) / 1000} kwp={kwp} />
      <div className="solar-summary-main">
        <div className="sun-tiles">
          {tiles.map((t) => (
            <div className="sun-tile" key={t.label}>
              <span className="sun-tile-label">{t.label}</span>
              <span className="sun-tile-value">{t.value === null ? '–' : fmt.kwh(t.value)}</span>
              {t.chip}
            </div>
          ))}
        </div>
        <p className="hint">
          {panelen} panelen, {fmt.one(kwp)} kWp. {m.avgYear !== null && kwp > 0 && `Dat is ${fmt.int(m.avgYear / kwp)} kWh per kWp per jaar. `}
          Sinds {MONTH_NAMES[parse(m.first).m - 1]} {parse(m.first).y} samen {fmt.one(m.total / 1000)} MWh.
        </p>
      </div>
    </section>
  );
}

/** De historie: per maand (jaren onder elkaar) of per dag (kalender van één jaar), met de records eronder. */
function History({ m }: { m: Model }) {
  const [view, setView] = useState<'maand' | 'dag'>('maand');
  const month = m.bestMonth ? parse(`${m.bestMonth.key}-01`) : null;
  return (
    <Card
      title={view === 'maand' ? 'Opbrengst per maand' : 'Opbrengst per dag'}
      subtitle={view === 'maand' ? 'In kWh. Hoe geler, hoe meer zon. Een stippellijn betekent dat de maand niet compleet is.' : 'Elk vakje is een dag. Wijs een dag aan voor de opbrengst.'}
      actions={
        <Segmented
          value={view}
          options={[
            { value: 'maand', label: 'Per maand' },
            { value: 'dag', label: 'Per dag' },
          ]}
          onChange={setView}
        />
      }
    >
      {view === 'maand' ? <SeasonMatrix m={m} /> : <CalendarHeat m={m} />}
      <p className="hint solar-records">
        Beste dag: {fmt.kwh(m.best.kwh)} op {plainDate(m.best.d)}.{month && m.bestMonth && ` Beste maand: ${fmt.kwh(m.bestMonth.kwh)} in ${MONTH_NAMES[month.m - 1]} ${month.y}.`} Beste jaar: {m.bestYear.year}, {m.bestYear.complete ? '' : 'minstens '}
        {fmt.kwh(m.bestYear.total)}.{m.gaps.map((g) => ` In het archief ontbreken ${g.days} dagen, van ${plainDate(g.from)} tot en met ${plainDate(g.to)}.`).join('')}
      </p>
    </Card>
  );
}

/** Jaarkalender: elke dag een vakje, hoe geler hoe meer zon. */
function CalendarHeat({ m }: { m: Model }) {
  const [year, setYear] = useState(m.years[m.years.length - 1]);
  const [hover, setHover] = useState<{ d: string; kwh: number | null } | null>(null);
  const STEP = 17;
  const LEFT = 26;
  const TOP = 18;
  const jan1 = `${year}-01-01`;
  const offset = weekday(jan1);
  const n = isLeap(year) ? 366 : 365;
  const cols = Math.ceil((offset + n) / 7);
  const cells = Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10);
    return { d, col: Math.floor((offset + i) / 7), row: (offset + i) % 7, kwh: m.byDay.get(d) ?? null };
  });
  const monthStarts = cells.filter((c) => c.d.endsWith('-01'));
  const stat = m.yearStats.find((y) => y.year === year);
  return (
    <>
      <div className="solar-cal-head">
      <div className="solar-readout" aria-live="polite">
        {hover ? (
          <>
            <strong>{hover.kwh === null ? 'geen meting' : fmt.kwh(hover.kwh)}</strong> · {longDate(hover.d)}
          </>
        ) : (
          <>
            <strong>{stat ? fmt.kwh(stat.total) : '–'}</strong> in {year}
            {stat && !stat.complete ? ' (niet het hele jaar)' : ''}
          </>
        )}
      </div>
        <div className="year-chips" role="radiogroup" aria-label="Jaar">
          {m.years.map((y) => (
            <button key={y} type="button" role="radio" aria-checked={y === year} className={y === year ? 'active' : ''} onClick={() => setYear(y)}>
              {y}
            </button>
          ))}
        </div>
      </div>
      <div className="solar-scroll">
        <svg className="solar-cal" viewBox={`0 0 ${LEFT + cols * STEP} ${TOP + 7 * STEP}`} role="img" aria-label={`Opbrengst per dag in ${year}`} onMouseLeave={() => setHover(null)}>
          {monthStarts.map((c) => (
            <text key={c.d} x={LEFT + c.col * STEP} y={11} className="solar-axis">
              {MONTHS[parse(c.d).m - 1]}
            </text>
          ))}
          {[0, 2, 4].map((r) => (
            <text key={r} x={0} y={TOP + r * STEP + 11} className="solar-axis">
              {WEEKDAYS[r]}
            </text>
          ))}
          {cells.map((c) => (
            <rect
              key={c.d}
              x={LEFT + c.col * STEP}
              y={TOP + c.row * STEP}
              width={14}
              height={14}
              rx={4}
              className={c.kwh === null ? 'cal-missing' : 'cal-day'}
              style={c.kwh === null ? undefined : { fill: heat(c.kwh / m.p98) }}
              onMouseEnter={() => setHover({ d: c.d, kwh: c.kwh })}
            />
          ))}
        </svg>
      </div>
      <div className="solar-scale" aria-hidden="true">
        <span>minder</span>
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => (
          <i key={t} style={{ background: heat(t) }} />
        ))}
        <span>meer</span>
      </div>
    </>
  );
}

/** Seizoensmatrix: jaren onder elkaar, maanden naast elkaar. */
function SeasonMatrix({ m }: { m: Model }) {
  const maxMonth = Math.max(...m.years.flatMap((y) => MONTHS.map((_, i) => m.monthCell(y, i + 1)?.kwh ?? 0)), 1);
  const maxYear = Math.max(...m.yearStats.map((y) => y.total), 1);
  return (
      <div className="solar-scroll">
        <div className="season">
          <div className="season-row season-head">
            <span />
            {MONTHS.map((mo) => (
              <span key={mo}>{mo}</span>
            ))}
            <span className="season-total-h">jaar</span>
          </div>
          {[...m.yearStats].reverse().map((ys) => (
            <div className="season-row" key={ys.year}>
              <span className="season-year">{ys.year}</span>
              {MONTHS.map((mo, i) => {
                const c = m.monthCell(ys.year, i + 1);
                return (
                  <span
                    key={mo}
                    className={`season-cell ${c ? '' : 'is-none'} ${c && !c.full ? 'is-partial' : ''}`}
                    style={c ? { background: heat(c.kwh / maxMonth), color: c.kwh / maxMonth > 0.4 ? '#2a1c00' : 'var(--text-secondary)' } : undefined}
                    title={c ? `${MONTH_NAMES[i]} ${ys.year}: ${fmt.kwh(c.kwh)}${c.full ? '' : ' (niet compleet)'}` : undefined}
                  >
                    {c ? fmt.int(c.kwh) : ''}
                  </span>
                );
              })}
              <span className="season-total">
                <strong>{fmt.int(ys.total)}</strong>
                <i style={{ width: `${(ys.total / maxYear) * 100}%` }} className={ys.complete ? '' : 'is-partial'} />
              </span>
            </div>
          ))}
        </div>
      </div>
  );
}

/** zoveel dagen kun je kiezen onder het dagverloop */
const STRIP_DAYS = 28;

/** Een dag in detail: het vermogen per kwartier, met een strook van de laatste dagen om uit te kiezen. */
function DayProfile({ quarters, lastDay }: { quarters: SolarQuartersData; lastDay: string }) {
  const keys = useMemo(() => Object.keys(quarters.days).sort().slice(-STRIP_DAYS), [quarters]);
  const kwhOf = useCallback((k: string) => quarters.days[k].reduce((s, w) => s + w, 0) * 0.25 / 1000, [quarters]);
  const [picked, setPicked] = useState<string | null>(null);
  const sel = picked && quarters.days[picked] ? picked : keys[keys.length - 1];
  if (!sel) return null;
  const series = quarters.days[sel];
  const W = 520;
  const H = 330;
  const PAD = { l: 48, r: 10, t: 12, b: 24 };
  const peakW = Math.max(...series, 1);
  const peakIdx = series.indexOf(Math.max(...series));
  const ticks = niceTicks(0, peakW / 1000, 3);
  const top = ticks[ticks.length - 1] * 1000;
  const x = (i: number) => PAD.l + (i / 95) * (W - PAD.l - PAD.r);
  const y = (w: number) => PAD.t + (1 - w / top) * (H - PAD.t - PAD.b);
  const line = series.map((w, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(w).toFixed(1)}`).join('');
  const area = `${line}L${x(95)},${y(0)}L${x(0)},${y(0)}Z`;
  const clock = (i: number) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`;
  const dayMax = Math.max(...keys.map(kwhOf), 1);
  return (
    <Card title="Verloop van een dag" subtitle="Vermogen per kwartier. Kies onderaan een andere dag.">
      <div className="solar-readout">
        <strong>{fmt.kwh(kwhOf(sel))}</strong> · {longDate(sel)} · piek {fmt.one(peakW / 1000)} kW om {clock(peakIdx)}
      </div>
      <svg className="solar-day" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Vermogen per kwartier op ${longDate(sel)}`}>
        <defs>
          <linearGradient id="day-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--sun)" stopOpacity="0.75" />
            <stop offset="100%" stopColor="var(--sun)" stopOpacity="0.04" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t * 1000)} y2={y(t * 1000)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t * 1000) + 4} textAnchor="end" className="solar-axis">
              {fmt.one(t)} kW
            </text>
          </g>
        ))}
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => (
          <text key={h} x={x(Math.min(95, h * 4))} y={H - 8} textAnchor="middle" className="solar-axis">
            {h}u
          </text>
        ))}
        <path d={area} fill="url(#day-fill)" />
        <path d={line} className="day-line" fill="none" />
        <circle cx={x(peakIdx)} cy={y(peakW)} r={5} className="day-peak" />
      </svg>
      {keys[keys.length - 1] < lastDay && (
        <p className="hint">
          De kwartierdata loopt tot en met {shortDate(keys[keys.length - 1])}; de dagtotalen lopen tot en met {shortDate(lastDay)}.
        </p>
      )}
      <div className="day-strip" role="radiogroup" aria-label="Kies een dag">
        {keys.map((k, idx) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === sel}
            className={k === sel ? 'active' : ''}
            title={`${shortDate(k)}: ${fmt.kwh(kwhOf(k))}`}
            onClick={() => setPicked(k)}
          >
            <i style={{ height: `${Math.max(4, (kwhOf(k) / dayMax) * 100)}%` }} />
            <span>
              {parse(k).d}
              {(parse(k).d === 1 || idx === 0) && <em>{MONTHS[parse(k).m - 1]}</em>}
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}

interface Props {
  live: { data: LiveReading | null; error: string | null };
  /** piekvermogen van de installatie in kWp */
  kwp: number;
  panelen: number;
}

export function SolarPage({ kwp, panelen }: Props) {
  const fetchDays = useCallback(() => api.solarDays(), []);
  const fetchQuarters = useCallback(() => api.solarQuarters(), []);
  const fetchSolar = useCallback(() => api.solar(), []);
  const days = usePoll<SolarDaysData>(fetchDays, 10 * 60_000);
  const quarters = usePoll<SolarQuartersData>(fetchQuarters, 10 * 60_000);
  const sol = usePoll<SolarData>(fetchSolar, 5 * 60_000);
  const model = useSolarModel(days.data);
  const now = useNow(60_000);

  if (!days.data && !days.error) return <p className="hint">Opbrengst ophalen…</p>;
  if (!model) {
    return (
      <Card title="Zonnepanelen" subtitle="Nog geen opbrengst van de omvormer gevonden">
        <p className="hint">
          Deze pagina laat de opwek van SolarEdge zien. Koppel SolarEdge in <code>.env</code> en geef eenmalig toestemming; daarna vullen de grafieken zich vanzelf.
          {sol.data?.connectUrl && (
            <>
              {' '}
              <a href={sol.data.connectUrl}>Geef toestemming bij SolarEdge</a>.
            </>
          )}
        </p>
      </Card>
    );
  }
  const solar = sol.data?.configured ? sol.data : null;
  return (
    <div className="span-2 solar-page">
      <Summary m={model} solar={solar} kwp={kwp} panelen={panelen} />
      <div className="solar-pair">
        <SelfUse />
        {quarters.data && Object.keys(quarters.data.days).length > 0 && <DayProfile quarters={quarters.data} lastDay={addDays(todayNL(now), -1)} />}
      </div>
      <History m={model} />
    </div>
  );
}
