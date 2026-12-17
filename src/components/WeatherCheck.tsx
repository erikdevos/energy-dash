import { useMemo } from 'react';
import { api, type HourlyWeather, type MeterDagen } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { fmt, linear, niceTicks, useWidth } from './charts/scale';

/*
 * Verbruik tegenover vorig jaar bij gelijk weer.
 *
 * Het verbruik van het huis hangt vooral af van de kou. Daarom leren we uit de vorige winter (1 november t/m 31 maart)
 * hoeveel stroom je per dag van het net afnam bij elke temperatuur (een rechte lijn: basis + hoeveel per graad onder de
 * 15 °C). Daarmee rekenen we voor elke dag van deze winter uit wat je bij dit weer zou verbruiken, en leggen we dat naast
 * wat je werkelijk afnam. Dat is een indicatie: er zijn meer dingen dan het weer die meespelen.
 */

const BASE_TEMP = 15;
/** Een dag telt als uitschieter als de afwijking meer dan zoveel keer de gewone spreiding is. */
const OUTLIER_SD = 1.5;
/** Pas tonen als er minstens zoveel dagen van deze winter zijn. */
const MIN_DAYS = 14;

interface DayPoint {
  d: string;
  actual: number;
  temp: number;
  expected: number;
}

interface Result {
  winterStart: string;
  refStart: string;
  refEnd: string;
  refDays: number;
  base: number;
  perDegree: number;
  sd: number;
  r2: number;
  points: DayPoint[];
  actual: number;
  expected: number;
  months: Array<{ key: string; label: string; actual: number; expected: number; days: number }>;
  outliers: DayPoint[];
}

/** Het jaar waarin de huidige (of net afgelopen) stookperiode begon: vanaf november. */
function winterStartYear(last: string): number {
  const y = Number(last.slice(0, 4));
  return Number(last.slice(5, 7)) >= 11 ? y : y - 1;
}

/** Gemiddelde temperatuur per dag (UTC-dag, genoeg voor deze vergelijking), alleen dagen met bijna alle uren. */
function dailyTemps(w: HourlyWeather): Map<string, number> {
  const sums = new Map<string, { s: number; n: number }>();
  w.t.forEach((t, i) => {
    const c = w.tempC[i];
    if (!Number.isFinite(c)) return;
    const key = new Date(t).toISOString().slice(0, 10);
    const e = sums.get(key) ?? { s: 0, n: 0 };
    e.s += c;
    e.n += 1;
    sums.set(key, e);
  });
  const out = new Map<string, number>();
  for (const [k, v] of sums) if (v.n >= 20) out.set(k, v.s / v.n);
  return out;
}

function compute(meter: MeterDagen, weather: HourlyWeather): Result | null {
  const days = meter.days;
  if (!days.length) return null;
  const y = winterStartYear(meter.through);
  const refFrom = `${y - 1}-11-01`;
  const refTo = `${y}-03-31`;
  const curFrom = `${y}-11-01`;
  const temps = dailyTemps(weather);
  const afname = (d: MeterDagen['days'][number]) => d.afnameNormaal + d.afnameDal;
  const ref = days.filter((d) => d.d >= refFrom && d.d <= refTo && temps.has(d.d));
  const cur = days.filter((d) => d.d >= curFrom && temps.has(d.d));
  if (ref.length < 60 || cur.length < MIN_DAYS) return null;

  // kleinste kwadraten: afname = base + perDegree * graden onder de stookgrens
  const xs = ref.map((d) => Math.max(0, BASE_TEMP - (temps.get(d.d) as number)));
  const ys = ref.map(afname);
  const n = ref.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  if (sxx === 0) return null;
  const perDegree = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx;
  const base = my - perDegree * mx;
  const ssRes = ys.reduce((a, y2, i) => a + (y2 - (base + perDegree * xs[i])) ** 2, 0);
  const ssTot = ys.reduce((a, y2) => a + (y2 - my) ** 2, 0);
  const sd = Math.sqrt(ssRes / (n - 2));
  const r2 = ssTot ? 1 - ssRes / ssTot : 0;

  const points: DayPoint[] = cur.map((d) => {
    const temp = temps.get(d.d) as number;
    return { d: d.d, actual: afname(d), temp, expected: base + perDegree * Math.max(0, BASE_TEMP - temp) };
  });
  const byMonth = new Map<string, { actual: number; expected: number; days: number }>();
  for (const p of points) {
    const e = byMonth.get(p.d.slice(0, 7)) ?? { actual: 0, expected: 0, days: 0 };
    e.actual += p.actual;
    e.expected += p.expected;
    e.days += 1;
    byMonth.set(p.d.slice(0, 7), e);
  }
  return {
    winterStart: curFrom,
    refStart: ref[0].d,
    refEnd: ref[ref.length - 1].d,
    refDays: n,
    base,
    perDegree,
    sd,
    r2,
    points,
    actual: points.reduce((a, p) => a + p.actual, 0),
    expected: points.reduce((a, p) => a + p.expected, 0),
    months: [...byMonth].map(([key, v]) => ({ key, label: new Date(`${key}-15`).toLocaleDateString('nl-NL', { month: 'long' }), ...v })),
    outliers: points.filter((p) => p.actual - p.expected > OUTLIER_SD * sd).sort((a, b) => b.actual - b.expected - (a.actual - a.expected)),
  };
}

const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });

function Chart({ res }: { res: Result }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const H = 220;
  const m = { l: 40, r: 8, t: 22, b: 26 };
  const pts = res.points;
  const maxY = Math.max(...pts.map((p) => Math.max(p.actual, p.expected)), 10);
  const ticks = niceTicks(0, maxY, 4);
  const w = Math.max(width, 280);
  const x = linear([0, pts.length], [m.l, w - m.r]);
  const y = linear([ticks[0], ticks[ticks.length - 1]], [H - m.b, m.t]);
  const bw = Math.max(1.5, (w - m.l - m.r) / pts.length - 1.5);
  const step = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor((w - m.l) / 70))));
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i + 0.5).toFixed(1)},${y(p.expected).toFixed(1)}`).join('');
  return (
    <div ref={ref} className="weather-chart">
      {width > 0 && (
        <svg width={w} height={H} role="img" aria-label="Gemeten afname per dag tegenover wat je bij dat weer zou verwachten">
          <text x={0} y={10} textAnchor="start" className="tick">kWh per dag</text>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={w - m.r} y1={y(t)} y2={y(t)} className="grid" />
              <text x={m.l - 6} y={y(t) + 4} textAnchor="end" className="tick">{t}</text>
            </g>
          ))}
          {pts.map((p, i) => {
            const out = p.actual - p.expected > OUTLIER_SD * res.sd;
            return (
              <rect key={p.d} x={x(i) + 0.75} y={y(p.actual)} width={bw} height={Math.max(0, y(0) - y(p.actual))} rx={1.5} fill={out ? 'var(--series-2)' : 'var(--series-1)'} opacity={out ? 1 : 0.55}>
                <title>{`${dayLabel(p.d)}: ${p.actual} kWh gemeten, ${Math.round(p.expected)} kWh verwacht bij ${p.temp.toFixed(1)} °C`}</title>
              </rect>
            );
          })}
          <path d={line} fill="none" stroke="var(--text-primary)" strokeWidth={1.75} />
          {pts.map((p, i) =>
            i % step === 0 ? (
              <text key={p.d} x={x(i + 0.5)} y={H - 8} textAnchor="middle" className="tick">{dayLabel(p.d)}</text>
            ) : null,
          )}
        </svg>
      )}
    </div>
  );
}

/** Wacht-functie zolang we nog niet weten vanaf wanneer het weer nodig is (stabiel, zodat de poll niet opnieuw start). */
const WAIT = () => new Promise<HourlyWeather>(() => {});

export function WeatherCheck() {
  const { data: meter } = usePoll(api.meterDagen, 30 * 60_000);
  const winterFrom = useMemo(() => (meter ? Date.UTC(winterStartYear(meter.through) - 1, 9, 31) : null), [meter]);
  const fetchWeather = useMemo(() => (winterFrom === null ? null : () => api.weatherHourly(winterFrom)), [winterFrom]);
  const { data: weather } = usePoll(fetchWeather ?? WAIT, 6 * 3600_000);
  const res = useMemo(() => (meter && weather && fetchWeather ? compute(meter, weather) : null), [meter, weather, fetchWeather]);
  if (!res) return null;

  const diff = res.actual - res.expected;
  const pct = res.expected ? diff / res.expected : 0;
  const same = Math.abs(pct) < 0.05;
  const verdict = same ? 'ongeveer evenveel' : diff > 0 ? `${fmt.int(Math.round(diff))} kWh (${fmt.pct(Math.abs(pct))}) meer` : `${fmt.int(Math.round(-diff))} kWh (${fmt.pct(Math.abs(pct))}) minder`;
  const last = res.points[res.points.length - 1].d;
  const top = res.outliers.slice(0, 3);

  return (
    <Card
      id="weer"
      className="span-2"
      title="Verbruik tegenover vorig jaar, bij gelijk weer"
      subtitle={`Afname van het net per dag sinds ${dayLabel(res.winterStart)}, tegenover wat je vorige winter bij dezelfde temperatuur verbruikte.`}
    >
      <p className={`fit-summary ${!same && diff > 0 ? 'warn' : ''}`}>
        Sinds {dayLabel(res.winterStart)} nam je {fmt.int(Math.round(res.actual))} kWh van het net af. Met het weer van deze dagen en je verbruik van vorige winter had ik{' '}
        {fmt.int(Math.round(res.expected))} kWh verwacht: {same ? 'je zit op ongeveer hetzelfde niveau' : `je zit op ${verdict}`}.
        {!same && diff > 0 && ' Wat het veroorzaakt, zie je hier niet: denk aan hoe je stookt (bijvoorbeeld meer elektrisch verwarmen), de airco, de boiler of een nieuw apparaat. Nieuwe kozijnen zouden het verschil juist kleiner moeten maken.'}
      </p>
      <Chart res={res} />
      <p className="hint">
        Blauw is wat je per dag afnam, de lijn is wat bij het weer van die dag verwacht werd, oranje zijn dagen die ruim boven de verwachting zitten.
      </p>
      <div className="stat-grid">
        {res.months.map((mo) => (
          <div key={mo.key} className="stat">
            <span className="k">{mo.label}{mo.key === last.slice(0, 7) && mo.days < 25 ? ` (${mo.days} dagen)` : ''}</span>
            <strong>{fmt.int(Math.round(mo.actual))} kWh</strong>
            <span className="hint">verwacht {fmt.int(Math.round(mo.expected))} kWh</span>
          </div>
        ))}
      </div>
      {top.length > 0 && (
        <p className="hint">
          Grootste uitschieters: {top.map((p) => `${dayLabel(p.d)} (${p.actual} kWh, verwacht ${Math.round(p.expected)} bij ${p.temp.toFixed(0)} °C)`).join('; ')}.
        </p>
      )}
      <details className="fold">
        <summary>Hoe is dit berekend?</summary>
        <p className="hint">
          Uit {res.refDays} dagen van {dayLabel(res.refStart)} {res.refStart.slice(0, 4)} t/m {dayLabel(res.refEnd)} {res.refEnd.slice(0, 4)} volgt een basis van {fmt.int(Math.round(res.base))} kWh per dag
          plus {res.perDegree.toFixed(1).replace('.', ',')} kWh per graad onder de {BASE_TEMP} °C. De dagelijkse spreiding is ongeveer {fmt.int(Math.round(res.sd))} kWh en de lijn verklaart {fmt.pct(Math.max(0, res.r2))} van de verschillen
          tussen dagen. Dat is een ruwe maat. Zon, de pelletkachel, thuis zijn en de vloer boven de garage tellen niet mee. De meterstanden zijn op hele kWh afgerond, dus een enkele dag kan 1 kWh afwijken. Het weer is het daggemiddelde per UTC-dag van Open-Meteo.
        </p>
      </details>
    </Card>
  );
}
