import { useCallback, useMemo, useState } from 'react';
import { api, type AdaxData, type MeterDagen } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { fmt, niceTicks } from './charts/scale';
import '../styles/where.css';

/*
 * Waar blijft de stroom: het huisverbruik per week, uitgesplitst in wat we meten (de Adax-radiatoren per kamer) en wat we afleiden
 * (de basis op zomerniveau en de rest). Gemeten posten staan effen, afgeleide posten gestreept. Per week en niet per dag, omdat het
 * verschil per dag te veel schommelt: de Adax-dag loopt van 04:00 tot 04:00, de meterstanden van middernacht tot middernacht en
 * de standen van de leverancier zijn op hele kWh afgerond.
 */

const TZ = 'Europe/Amsterdam';
const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--comp-1)', 'var(--comp-2)'];
const MIN_DAYS = 3;
const MAX_WEEKS = 14;
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const mondayOf = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
};
const shortDate = (d: string) => {
  const [, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1]}`;
};
const addDay = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const kwhDay = (v: number) => `${fmt.one(v)} kWh/dag`;

interface Week {
  start: string;
  /** aantal dagen met zowel huisverbruik als alle Adax-dagtotalen */
  n: number;
  house: number;
  /** per ruimte (gemeten), in dezelfde volgorde als rooms */
  rooms: number[];
  /** afgeleid: basis op zomerniveau en de rest, null als er geen zomerniveau bekend is */
  basis: number | null;
  rest: number;
  /** verschil zoals het uitkomt, kan negatief zijn (het huis verbruikte minder dan radiatoren plus zomerbasis) */
  restRaw: number;
}

interface Model {
  rooms: Array<{ id: string; naam: string; color: string }>;
  weeks: Week[];
  base: number | null;
  baseYear: number | null;
}

function build(meter: MeterDagen, adax: AdaxData): Model | null {
  const rooms = adax.rooms.map((r) => ({ id: r.id, naam: r.naam, color: '' }));
  if (!rooms.length) return null;
  const perRoom = adax.rooms.map((r) => new Map(r.uren.map(([t, wh]) => [stamp.format(t), wh / 1000])));

  // zomerniveau: gemiddeld huisverbruik van juni tot en met augustus van het laatste jaar waarvan we minstens 60 dagen hebben
  const byYear = new Map<number, number[]>();
  for (const d of meter.days) {
    const m = Number(d.d.slice(5, 7));
    if (d.verbruik !== undefined && m >= 6 && m <= 8) (byYear.get(Number(d.d.slice(0, 4))) ?? byYear.set(Number(d.d.slice(0, 4)), []).get(Number(d.d.slice(0, 4)))!).push(d.verbruik);
  }
  const baseYear = [...byYear].filter(([, v]) => v.length >= 60).map(([y]) => y).sort().at(-1) ?? null;
  const base = baseYear === null ? null : byYear.get(baseYear)!.reduce((a, b) => a + b, 0) / byYear.get(baseYear)!.length;

  const weeks = new Map<string, { n: number; house: number; rooms: number[] }>();
  for (const d of meter.days) {
    if (d.verbruik === undefined) continue;
    const vals = perRoom.map((m) => m.get(d.d));
    if (vals.some((v) => v === undefined)) continue;
    const key = mondayOf(d.d);
    const w = weeks.get(key) ?? weeks.set(key, { n: 0, house: 0, rooms: perRoom.map(() => 0) }).get(key)!;
    w.n++;
    w.house += d.verbruik;
    vals.forEach((v, i) => (w.rooms[i] += v as number));
  }
  const out: Week[] = [];
  for (const [start, w] of [...weeks].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (w.n < MIN_DAYS) continue;
    const house = w.house / w.n;
    const rs = w.rooms.map((v) => v / w.n);
    const measured = rs.reduce((a, b) => a + b, 0);
    const left = house - measured;
    const basis = base === null ? null : Math.max(0, Math.min(base, left));
    const restRaw = left - (base ?? 0);
    out.push({ start, n: w.n, house, rooms: rs, basis, rest: Math.max(0, restRaw), restRaw });
  }
  // kleur per ruimte op volgorde van verbruik, het grootste eerst
  const totals = rooms.map((_, i) => out.reduce((s, w) => s + w.rooms[i], 0));
  const order = rooms.map((_, i) => i).sort((a, b) => totals[b] - totals[a]);
  order.forEach((idx, rank) => (rooms[idx].color = COLORS[rank % COLORS.length]));
  return { rooms, weeks: out.slice(-MAX_WEEKS), base, baseYear };
}

export function WhereCard() {
  const fetchMeter = useCallback(() => api.meterDagen(), []);
  const fetchAdax = useCallback(() => api.adax(), []);
  const meter = usePoll<MeterDagen>(fetchMeter, 30 * 60_000);
  const adax = usePoll<AdaxData>(fetchAdax, 30 * 60_000);
  const [hover, setHover] = useState<number | null>(null);
  const model = useMemo(() => (meter.data && adax.data ? build(meter.data, adax.data) : null), [meter.data, adax.data]);

  const title = 'Waar blijft de stroom';
  if (!model || !model.weeks.length) {
    return (
      <Card title={title} className="span-2">
        <p className="hint">
          {meter.data && adax.data
            ? 'Nog te weinig dagen met zowel het huisverbruik uit de meterstanden en opwek als de dagtotalen van de Adax-radiatoren om weken te vergelijken.'
            : (meter.error ?? adax.error ?? 'Gegevens ophalen…')}
        </p>
      </Card>
    );
  }
  const { rooms, weeks, base, baseYear } = model;
  const W = 760;
  const H = 260;
  const PAD = { l: 52, r: 10, t: 14, b: 30 };
  const plotW = W - PAD.l - PAD.r;
  const top = niceTicks(0, Math.max(...weeks.map((w) => w.house), 1), 4);
  const yMax = top[top.length - 1];
  const y = (v: number) => PAD.t + (1 - v / yMax) * (H - PAD.t - PAD.b);
  const slot = plotW / weeks.length;
  const bw = Math.min(46, slot * 0.7);
  const x0 = (i: number) => PAD.l + i * slot + (slot - bw) / 2;

  const total = weeks.reduce((s, w) => s + w.house, 0);
  const share = (f: (w: Week) => number) => (total > 0 ? weeks.reduce((s, w) => s + f(w), 0) / total : 0);
  const sRooms = rooms.map((_, i) => share((w) => w.rooms[i]));
  const sBasis = share((w) => w.basis ?? 0);
  const sRest = share((w) => w.rest);
  const hw = hover !== null ? weeks[hover] : null;
  const days = weeks.reduce((s, w) => s + w.n, 0);

  return (
    <Card
      title={title}
      className="span-2"
      subtitle="Het huisverbruik per week in kWh per dag. Effen is gemeten (de Adax-radiatoren), gestreept is afgeleid (de basis en de rest)."
    >
      <div className="solar-readout" aria-live="polite">
        {hw ? (
          <>
            <strong>
              {shortDate(hw.start)} – {shortDate(addDay(hw.start, 6))}
            </strong>{' '}
            ({hw.n} {hw.n === 1 ? 'dag' : 'dagen'}) · huis <strong>{kwhDay(hw.house)}</strong> · {rooms.map((r, i) => `${r.naam} ${fmt.one(hw.rooms[i])}`).join(' · ')}
            {hw.basis !== null && ` · basis ${fmt.one(hw.basis)} (geschat)`} · {base === null ? 'overig' : 'rest'} {fmt.one(hw.rest)} (afgeleid)
            {hw.restRaw < -0.5 && base !== null && ' · het huis verbruikte minder dan radiatoren plus zomerbasis'}
          </>
        ) : (
          <>
            Over {weeks.length} weken ({days} dagen): <strong>{fmt.pct(sRooms.reduce((a, b) => a + b, 0))}</strong> gaat naar de Adax-radiatoren
            {base !== null ? (
              <>
                , <strong>{fmt.pct(sBasis)}</strong> naar de basis en <strong>{fmt.pct(sRest)}</strong> is rest
              </>
            ) : (
              <>
                , <strong>{fmt.pct(sRest)}</strong> is overig
              </>
            )}
            .
          </>
        )}
      </div>
      <svg className="where-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Huisverbruik per week, verdeeld over radiatoren, basis en rest" onMouseLeave={() => setHover(null)}>
        <defs>
          <pattern id="where-basis" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--text-muted)" opacity="0.14" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--text-muted)" strokeWidth="2" opacity="0.8" />
          </pattern>
          <pattern id="where-rest" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <rect width="6" height="6" fill="var(--sun)" opacity="0.14" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--sun-deep)" strokeWidth="2" opacity="0.9" />
          </pattern>
        </defs>
        {top.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {t === yMax ? `${fmt.int(t)} kWh/dag` : fmt.int(t)}
            </text>
          </g>
        ))}
        {weeks.map((w, i) => {
          let acc = 0;
          const seg = (v: number, fill: string, key: string) => {
            if (v <= 0) return null;
            const y1 = y(acc + v);
            const y0 = y(acc);
            acc += v;
            return <rect key={key} x={x0(i)} y={y1} width={bw} height={Math.max(0.5, y0 - y1)} fill={fill} rx={2} />;
          };
          return (
            <g key={w.start} opacity={hover === null || hover === i ? 1 : 0.55}>
              {rooms.map((r, ri) => seg(w.rooms[ri], r.color, r.id))}
              {seg(w.basis ?? 0, 'url(#where-basis)', 'basis')}
              {seg(w.rest, 'url(#where-rest)', 'rest')}
              <text x={x0(i) + bw / 2} y={H - 12} textAnchor="middle" className="solar-axis">
                {shortDate(w.start)}
              </text>
              {w.n < 7 && (
                <text x={x0(i) + bw / 2} y={H - 1} textAnchor="middle" className="solar-axis where-days">
                  {w.n} d
                </text>
              )}
              <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={H - PAD.t - PAD.b} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      <div className="heat-legend where-legend" aria-hidden="true">
        {rooms.map((r) => (
          <span key={r.id}>
            <i style={{ background: r.color }} />
            {r.naam} (gemeten)
          </span>
        ))}
        {base !== null && (
          <span>
            <i className="where-legend-basis" />
            basis, geschat op zomerniveau
          </span>
        )}
        <span>
          <i className="where-legend-rest" />
          {base !== null ? 'rest, afgeleid' : 'overig, afgeleid'}
        </span>
      </div>
      <p className="hint">
        De radiatoren komen uit de dagtotalen van Adax. Het huisverbruik is de opwek van de omvormer plus afname min teruglevering uit de meterstanden.
        {base !== null && baseYear !== null && (
          <>
            {' '}
            De basis is een aanname: het gemiddelde huisverbruik van juni tot en met augustus {baseYear} ({kwhDay(base)}). Is het huis in de winter meer gaan verbruiken zonder dat de radiatoren
            dat verklaren, bijvoorbeeld door langer licht, het warme water of de droger, dan zit dat in de rest. De rest is dus het verschil en geen meting.
          </>
        )}{' '}
        Elke kolom is het gemiddelde van de dagen waarvoor alle gegevens er zijn, en een week met minder dan zeven dagen staat gemarkeerd. Weken met minder dan drie van zulke dagen ontbreken, bijvoorbeeld door een gat in de Adax-dagtotalen. Dagwaarden laat ik bewust weg: de Adax-dag loopt van 04:00 tot
        04:00 en de meterstanden zijn op hele kWh afgerond, waardoor het verschil per dag te veel schommelt.
      </p>
    </Card>
  );
}
