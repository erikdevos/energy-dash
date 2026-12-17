import { SelfUse } from './SelfUse';
import { useCallback, useMemo, useState } from 'react';
import { api, type LiveReading, type SolarData, type SolarDaysData, type SolarQuartersData } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { SunRing } from './SolarCard';
import { fmt, niceTicks } from './charts/scale';
import '../styles/solar.css';

/*
 * Pagina Zonnepanelen: wat je dak opwekt, visueel. Alles komt uit de dagopbrengsten van SolarEdge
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
const doy = (key: string) => {
  const { y, m, d } = parse(key);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86_400_000);
};
const longDate = (key: string) =>
  new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const plainDate = (key: string) =>
  new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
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
    const bestYear = full.length ? full.reduce((a, b) => (b.total > a.total ? b : a)) : null;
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

function Hero({ m, solar, kwp, panelen }: { m: Model; solar: SolarData | null; kwp: number; panelen: number }) {
  const nowKw = (solar?.nowW ?? 0) / 1000;
  const { y: fy, m: fm } = parse(m.first);
  return (
    <section className="card solar-hero">
      <div className="solar-hero-now">
        <SunRing kw={nowKw} kwp={kwp} />
        <span className="solar-hero-sub">{panelen} panelen · {fmt.one(kwp)} kWp</span>
      </div>
      <div className="solar-hero-big">
        <span className="solar-eyebrow">Sinds {MONTH_NAMES[fm - 1]} {fy} opgewekt</span>
        <span className="solar-hero-number">
          {fmt.one(m.total / 1000)} <small>MWh</small>
        </span>
        <div className="solar-hero-facts">
          {solar?.dayKwh !== undefined && (
            <span>
              <strong>{fmt.kwh(solar.dayKwh)}</strong> vandaag
            </span>
          )}
          {m.avgYear !== null && (
            <span>
              <strong>{fmt.int(m.avgYear)} kWh</strong> per volledig jaar
            </span>
          )}
          {m.avgYear !== null && kwp > 0 && (
            <span>
              <strong>{fmt.int(m.avgYear / kwp)}</strong> kWh per kWp
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function Records({ m }: { m: Model }) {
  const items: Array<{ label: string; value: string; note: string }> = [
    { label: 'Beste dag', value: fmt.kwh(m.best.kwh), note: longDate(m.best.d) },
  ];
  if (m.bestMonth) {
    const { y, m: mo } = parse(`${m.bestMonth.key}-01`);
    items.push({ label: 'Beste maand', value: fmt.kwh(m.bestMonth.kwh), note: `${MONTH_NAMES[mo - 1]} ${y}` });
  }
  if (m.bestYear) items.push({ label: 'Beste jaar', value: fmt.kwh(m.bestYear.total), note: String(m.bestYear.year) });
  return (
    <div className="solar-records">
      {items.map((i) => (
        <div className="solar-record" key={i.label}>
          <span className="solar-record-label">{i.label}</span>
          <strong className="solar-record-value">{i.value}</strong>
          <span className="solar-record-note">{i.note}</span>
        </div>
      ))}
    </div>
  );
}

/** Wat meetelt voor de records en het gemiddelde, en waar het archief gaten heeft. */
function Coverage({ m }: { m: Model }) {
  const full = m.yearStats.filter((y) => y.complete).map((y) => y.year);
  if (full.length === 0 && m.gaps.length === 0) return null;
  return (
    <p className="hint solar-coverage">
      {full.length > 0 && `Records en gemiddelde tellen alleen volledige jaren: ${full.join(' en ')}. `}
      {m.gaps.map((g) => `In het archief ontbreken ${g.days} dagen, van ${plainDate(g.from)} tot en met ${plainDate(g.to)}. `).join('')}
      {m.gaps.length > 0 && 'Die jaren staan wel in de kalender en de matrix, maar tellen niet mee in de records en de race.'}
    </p>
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
    <Card
      title="Elke dag een vakje"
      subtitle="Hoe geler, hoe meer zon. De winter is bleek, de zomer gloeit."
      actions={
        <div className="year-chips" role="radiogroup" aria-label="Jaar">
          {m.years.map((y) => (
            <button key={y} type="button" role="radio" aria-checked={y === year} className={y === year ? 'active' : ''} onClick={() => setYear(y)}>
              {y}
            </button>
          ))}
        </div>
      }
    >
      <div className="solar-readout" aria-live="polite">
        {hover ? (
          <>
            <strong>{hover.kwh === null ? 'geen meting' : fmt.kwh(hover.kwh)}</strong> · {longDate(hover.d)}
          </>
        ) : (
          <>
            <strong>{stat ? fmt.kwh(stat.total) : '–'}</strong> in {year}
            {stat && !stat.complete ? ' (nog niet het hele jaar)' : ''}
          </>
        )}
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
    </Card>
  );
}

/** Seizoensmatrix: jaren onder elkaar, maanden naast elkaar. */
function SeasonMatrix({ m }: { m: Model }) {
  const maxMonth = Math.max(...m.years.flatMap((y) => MONTHS.map((_, i) => m.monthCell(y, i + 1)?.kwh ?? 0)), 1);
  const maxYear = Math.max(...m.yearStats.filter((y) => y.complete).map((y) => y.total), 1);
  return (
    <Card title="Seizoenen naast elkaar" subtitle="Per maand opgewekt. Een stippellijn betekent dat de maand nog niet vol is.">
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
                    title={c ? `${MONTH_NAMES[i]} ${ys.year}: ${fmt.kwh(c.kwh)}${c.full ? '' : ' (nog niet vol)'}` : undefined}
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
    </Card>
  );
}

/** Race van de jaren: opgetelde opbrengst door het jaar heen. */
function YearRace({ m }: { m: Model }) {
  const W = 760;
  const H = 300;
  const PAD = { l: 44, r: 84, t: 14, b: 28 };
  const lines = useMemo(() => {
    const out: Array<{ year: number; pts: Array<[number, number]>; end: number }> = [];
    for (const year of m.years) {
      const len = isLeap(year) ? 366 : 365;
      const last = m.last.startsWith(String(year)) ? doy(m.last) + 1 : len;
      const first = m.first.startsWith(String(year)) ? doy(m.first) : 0;
      // jaren die pas halverwege begonnen, vergelijken niet eerlijk
      if (first > 10) continue;
      let acc = 0;
      let have = 0;
      const pts: Array<[number, number]> = [[0, 0]];
      for (let i = 0; i < last; i++) {
        const d = new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10);
        const v = m.byDay.get(d);
        if (v !== undefined) have++;
        acc += v ?? 0;
        pts.push([i + 1, acc]);
      }
      if (have / last < 0.95) continue;
      out.push({ year, pts, end: acc });
    }
    return out;
  }, [m]);
  if (lines.length < 2) return null;
  const maxY = Math.max(...lines.map((l) => l.end));
  const ticks = niceTicks(0, maxY, 4);
  const top = ticks[ticks.length - 1];
  const x = (d: number) => PAD.l + (d / 365) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  const currentYear = m.years[m.years.length - 1];
  // eindlabels uit elkaar houden als de lijnen dicht bij elkaar eindigen
  const labelY = new Map<number, number>();
  let prevY = -Infinity;
  for (const l of [...lines].sort((a, b) => b.end - a.end)) {
    const wanted = y(l.end) + 4;
    const placed = Math.max(wanted, prevY + 15);
    labelY.set(l.year, placed);
    prevY = placed;
  }
  // vergelijking met het vorige jaar op dezelfde dag van het jaar
  const cur = lines.find((l) => l.year === currentYear);
  const prev = lines.find((l) => l.year === currentYear - 1);
  const dayNo = cur ? cur.pts.length - 1 : 0;
  const prevSame = prev && dayNo > 0 && dayNo < prev.pts.length ? prev.pts[dayNo][1] : null;
  const verdict =
    cur && prev && prevSame !== null
      ? (() => {
          const diff = cur.end - prevSame;
          return `${currentYear} staat op ${fmt.int(cur.end)} kWh. ${prev.year} stond op dezelfde dag op ${fmt.int(prevSame)}: je ligt ${fmt.int(Math.abs(diff))} kWh ${diff >= 0 ? 'voor' : 'achter'}.`;
        })()
      : null;
  return (
    <Card title="De race van de jaren" subtitle="Opgeteld door het jaar heen. Loop je voor of achter op eerdere jaren?">
      {verdict && <div className="solar-readout">{verdict}</div>}
      <svg className="solar-race" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Opgetelde opbrengst per jaar, door het jaar heen">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {fmt.tick(t)}
            </text>
          </g>
        ))}
        {MONTHS.map((mo, i) => (
          <text key={mo} x={x(doy(`2023-${String(i + 1).padStart(2, '0')}-01`) + 15)} y={H - 8} textAnchor="middle" className="solar-axis">
            {mo}
          </text>
        ))}
        {lines.map((l, idx) => {
          const now = l.year === currentYear;
          const age = lines.length - 1 - idx;
          const path = l.pts.map(([dx, v], i) => `${i ? 'L' : 'M'}${x(dx).toFixed(1)},${y(v).toFixed(1)}`).join('');
          const end = l.pts[l.pts.length - 1];
          return (
            <g key={l.year} className={now ? 'race-now' : 'race-past'} style={now ? undefined : { opacity: Math.max(0.35, 0.85 - age * 0.18) }}>
              <path d={path} fill="none" />
              <circle cx={x(end[0])} cy={y(end[1])} r={now ? 5 : 3} />
              <text x={x(end[0]) + 9} y={labelY.get(l.year) ?? y(end[1]) + 4} className="race-label">
                {l.year} · {fmt.int(l.end)}
              </text>
            </g>
          );
        })}
      </svg>
    </Card>
  );
}

/** Een dag in detail: het vermogen per kwartier, met een strook van de laatste dagen om uit te kiezen. */
function DayProfile({ quarters, lastDay }: { quarters: SolarQuartersData; lastDay: string }) {
  const keys = useMemo(() => Object.keys(quarters.days).sort(), [quarters]);
  const kwhOf = useCallback((k: string) => quarters.days[k].reduce((s, w) => s + w, 0) * 0.25 / 1000, [quarters]);
  const [picked, setPicked] = useState<string | null>(null);
  const sel = picked && quarters.days[picked] ? picked : keys[keys.length - 1];
  if (!sel) return null;
  const series = quarters.days[sel];
  const W = 760;
  const H = 220;
  const PAD = { l: 58, r: 12, t: 22, b: 26 };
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
    <Card title="Een dag onder de loep" subtitle="Het vermogen per kwartier. Kies hieronder een dag van de afgelopen weken.">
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
          De kwartierdata loopt tot en met {shortDate(keys[keys.length - 1])}; de dagtotalen hierboven lopen tot en met {shortDate(lastDay)}.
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
      <Hero m={model} solar={solar} kwp={kwp} panelen={panelen} />
      <SelfUse />
      <Records m={model} />
      <Coverage m={model} />
      <CalendarHeat m={model} />
      <SeasonMatrix m={model} />
      <YearRace m={model} />
      {quarters.data && Object.keys(quarters.data.days).length > 0 && <DayProfile quarters={quarters.data} lastDay={model.last} />}
    </div>
  );
}
