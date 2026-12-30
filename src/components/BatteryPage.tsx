import { useCallback, useMemo, useState, type PointerEvent } from 'react';
import { api, type BatteryData, type BatteryMeting } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { exampleBattery, exampleTime, type ExampleSeason } from '../demo/battery';
import { QUARTER, addDays, dayStart } from '../demo/util';
import { Card } from './Card';
import { Segmented } from './controls';
import { Tooltip } from './charts/Tooltip';
import { fmt, linear, niceTicks, useWidth } from './charts/scale';
import { Rich } from './Rich';
import '../styles/battery.css';

/*
 * Pagina Thuisbatterij: lading, laden en leveren van de Indevolt. Zonder INDEVOLT_HOST draait de pagina op een verzonnen
 * voorbeeld (src/demo/battery.ts), dat overal als voorbeeld is aangeduid. Zodra de batterij gekoppeld is, verdwijnt dat.
 */

const TZ = 'Europe/Amsterdam';
const CHARGE = 'var(--series-1)';
const DELIVER = 'var(--series-2)';
const SOC = 'var(--series-3)';

const timeFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, day: 'numeric', month: 'short' });
const longFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const noon = (d: string) => Date.parse(`${d}T12:00:00Z`);
const watt = (w: number) => (Math.abs(w) >= 1000 ? `${fmt.one(Math.abs(w) / 1000)} kW` : `${fmt.int(Math.abs(w))} W`);
const duration = (hours: number) => {
  const min = Math.round((hours * 60) / 5) * 5;
  return min >= 60 ? `${Math.floor(min / 60)} u ${String(min % 60).padStart(2, '0')}` : `${min} min`;
};
/** wat de batterij in stand-by zelf verbruikt, is geen laden */
const REST_W = 25;
const powerText = (w: number | null) => (w === null ? 'geen meting' : Math.abs(w) < REST_W ? 'in rust' : w > 0 ? `laadt ${watt(w)}` : `levert ${watt(w)}`);

/* ---------- nu ---------- */

function Gauge({ soc, minSoc }: { soc: number | null; minSoc: number | null }) {
  const H = 172;
  const fill = soc === null ? 0 : (Math.max(0, Math.min(100, soc)) / 100) * H;
  return (
    <svg className="bat-gauge" viewBox="0 0 120 204" role="img" aria-label={soc === null ? 'Lading onbekend' : `Batterij ${fmt.int(soc)}% vol`}>
      <rect x="42" y="2" width="36" height="12" rx="4" className="bat-shell" />
      <rect x="6" y="14" width="108" height="186" rx="20" className="bat-shell" />
      <clipPath id="bat-inner">
        <rect x="13" y="21" width="94" height={H} rx="14" />
      </clipPath>
      <g clipPath="url(#bat-inner)">
        <rect x="13" y="21" width="94" height={H} className="bat-empty" />
        <rect x="13" y={21 + H - fill} width="94" height={fill} fill={SOC} className="bat-fill" />
        {minSoc !== null && minSoc > 0 && <line x1="13" x2="107" y1={21 + H * (1 - minSoc / 100)} y2={21 + H * (1 - minSoc / 100)} className="bat-min" />}
      </g>
    </svg>
  );
}

function Hero({ data }: { data: BatteryData }) {
  const now = data.now;
  if (!now) {
    return (
      <Card title="Nu" className="span-2">
        <p className="hint">{data.error ?? 'De batterij is ingesteld, maar er is nog geen meting. Dat duurt meestal minder dan een minuut.'}</p>
      </Card>
    );
  }
  const today = data.days.at(-1);
  const recent = data.days.slice(-30);
  const totIn = recent.reduce((s, d) => s + d.inKwh, 0);
  const totOut = recent.reduce((s, d) => s + d.outKwh, 0);
  const min = now.minSoc ?? 0;
  const left = now.capKwh !== null && now.soc !== null ? Math.max(0, ((now.soc - min) / 100) * now.capKwh) : null;
  const room = now.capKwh !== null && now.soc !== null ? ((100 - now.soc) / 100) * now.capKwh : null;
  const w = Math.abs(now.w ?? 0) < REST_W ? 0 : (now.w ?? 0);
  const status = now.stale ? 'off' : w > 0 ? 'charge' : w < 0 ? 'deliver' : 'idle';
  const label = now.stale ? 'Geen recente meting' : now.w === null ? 'Vermogen onbekend' : w > 0 ? `Laadt met ${watt(w)}` : w < 0 ? `Levert ${watt(w)}` : 'In rust';
  // pas een eindtijd noemen als het tempo iets voorstelt
  const eta =
    now.stale || Math.abs(w) < 50 ? null : w > 0 && room !== null ? `over ongeveer ${duration(room / (w / 1000))} vol` : w < 0 && left !== null ? `over ongeveer ${duration(left / (-w / 1000))} leeg` : null;
  const tiles: Array<{ label: string; value: string; sub: string }> = [
    { label: 'Vandaag geladen', value: fmt.kwh(today?.inKwh ?? 0), sub: 'uit zon of van het net' },
    { label: 'Vandaag geleverd', value: fmt.kwh(today?.outKwh ?? 0), sub: 'aan het huis' },
    {
      label: 'Rendement',
      value: totIn >= 10 ? fmt.pct(totOut / totIn) : 'nog te weinig data',
      sub: totIn >= 10 ? `${fmt.kwh(totIn - totOut)} verlies in ${recent.length} dagen` : 'verschijnt vanaf 10 kWh geladen',
    },
    { label: 'Stand', value: now.mode ?? 'onbekend', sub: now.meterOk === false ? 'P1-meter niet verbonden' : now.meterOk ? 'P1-meter verbonden' : 'P1-meter onbekend' },
  ];
  const facts = [
    now.capKwh !== null && `${fmt.one(now.capKwh)} kWh capaciteit`,
    now.minSoc !== null && `ondergrens ${fmt.int(now.minSoc)}%`,
    now.tempC !== null && `${fmt.int(now.tempC)} °C`,
    now.cycles !== null && `${fmt.int(now.cycles)} laadcycli`,
    now.soh !== null && `conditie ${fmt.int(now.soh)}%`,
  ].filter(Boolean);
  return (
    <Card title="Nu" className="span-2" subtitle={facts.join(' · ')}>
      <div className="bat-hero">
        <Gauge soc={now.soc} minSoc={now.minSoc} />
        <div className="bat-main">
          <span className="bat-soc">{now.soc === null ? '–' : fmt.int(now.soc)}<small>%</small></span>
          <span className={`bat-status is-${status}`}>{label}</span>
          <Rich as="p" className="bat-line">
            {[left !== null && `Nog ${fmt.one(left)} kWh te gebruiken`, eta].filter(Boolean).join(', ')}
          </Rich>
          {now.stale && <p className="hint">De laatste meting is van {dateFmt.format(now.t)} om {timeFmt.format(now.t)}.</p>}
          {data.error && <p className="error-line">{data.error}</p>}
        </div>
        <div className="bat-tiles">
          {tiles.map((t) => (
            <div key={t.label} className="bat-tile">
              <span className="bat-tile-label">{t.label}</span>
              <span className="bat-tile-value">{t.value}</span>
              <span className="bat-tile-sub">{t.sub}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/* ---------- dagverloop ---------- */

function DayCard({ data, vasteDeel }: { data: BatteryData; vasteDeel: number }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [which, setWhich] = useState<'vandaag' | 'gisteren'>('vandaag');
  const [hover, setHover] = useState<number | null>(null);
  const q = data.quarters;
  const at = data.now?.t ?? q.from;
  const start = which === 'vandaag' ? dayStart(at) : addDays(at, -1);
  const n = Math.round((addDays(start, 1) - start) / QUARTER);
  const off = Math.round((start - q.from) / QUARTER);
  const rows = Array.from({ length: n }, (_, i) => {
    const p = q.price[i + off] ?? null;
    return { t: start + i * QUARTER, soc: q.soc[i + off] ?? null, w: q.w[i + off] ?? null, price: p === null ? null : p * 1.21 + vasteDeel };
  });
  const hasPrice = rows.some((r) => r.price !== null);
  const seen = rows.filter((r) => r.w !== null);

  const L = 48;
  const R = 8;
  const inner = Math.max(0, width - L - R);
  const x = (i: number) => L + (i / n) * inner;
  const socTop = 22;
  const socH = 96;
  const wTop = socTop + socH + 38;
  const wH = 120;
  const pTop = wTop + wH + 38;
  const pH = hasPrice ? 64 : 0;
  const bottom = hasPrice ? pTop + pH : wTop + wH;
  const height = bottom + 24;
  const ySoc = linear([0, 100], [socTop + socH, socTop]);
  const peak = Math.max(400, ...seen.map((r) => Math.abs(r.w ?? 0)));
  const wMax = niceTicks(0, peak, 2).at(-1) ?? peak;
  const yW = linear([-wMax, wMax], [wTop + wH, wTop]);
  const prices = rows.flatMap((r) => (r.price === null ? [] : [r.price]));
  const pTicks = hasPrice ? niceTicks(Math.min(...prices), Math.max(...prices), 2) : [0, 1];
  const yP = linear([pTicks[0], pTicks[pTicks.length - 1]], [pTop + pH, pTop]);

  // aaneengesloten stukken, zodat een gat in de meting een gat blijft
  const runs: Array<Array<{ i: number; v: number }>> = [];
  rows.forEach((r, i) => {
    if (r.soc === null) return;
    const last = runs.at(-1);
    if (last && last[last.length - 1].i === i - 1) last.push({ i, v: r.soc });
    else runs.push([{ i, v: r.soc }]);
  });
  const socPath = (run: Array<{ i: number; v: number }>) => run.map((p, k) => `${k ? 'L' : 'M'}${x(p.i + 0.5).toFixed(1)},${ySoc(p.v).toFixed(1)}`).join('');
  let pricePath = '';
  rows.forEach((r, i) => {
    if (r.price === null) return;
    pricePath += `${i > 0 && rows[i - 1].price !== null ? 'L' : 'M'}${x(i).toFixed(1)},${yP(r.price).toFixed(1)}H${x(i + 1).toFixed(1)}`;
  });

  const h = hover !== null ? rows[hover] : null;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const i = Math.floor(((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / inner) * n);
    setHover(i >= 0 && i < n ? i : null);
  };
  const barW = Math.max(1, inner / n - 1);
  const hourly = rows.filter((_, i) => i % 4 === 0);

  return (
    <Card
      title="Verloop van de dag"
      className="span-2"
      subtitle={`${longFmt.format(start)}, per kwartier`}
      actions={
        <Segmented
          value={which}
          options={[
            { value: 'vandaag', label: 'Vandaag' },
            { value: 'gisteren', label: 'Gisteren' },
          ]}
          onChange={setWhich}
        />
      }
      table={
        <table>
          <thead>
            <tr><th>Tijd</th><th>Lading</th><th>Vermogen</th><th>Stroomprijs</th></tr>
          </thead>
          <tbody>
            {hourly.map((r) => (
              <tr key={r.t}>
                <td>{timeFmt.format(r.t)}</td>
                <td>{r.soc === null ? '–' : `${fmt.int(r.soc)}%`}</td>
                <td>{powerText(r.w)}</td>
                <td>{r.price === null ? '–' : fmt.perKwh(r.price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="bat-legend" aria-hidden="true">
        <span><i style={{ background: SOC }} />lading</span>
        <span><i style={{ background: CHARGE }} />laden</span>
        <span><i style={{ background: DELIVER }} />leveren aan het huis</span>
        {hasPrice && <span><i className="bat-key-price" />stroomprijs</span>}
      </div>
      <div ref={ref} className="bat-chart">
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label="Lading, vermogen en stroomprijs per kwartier" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)}>
            <text x={0} y={12} className="bat-panel">Lading (%)</text>
            {[0, 50, 100].map((t) => (
              <g key={t}>
                <line x1={L} x2={width - R} y1={ySoc(t)} y2={ySoc(t)} className="solar-grid" />
                <text x={L - 8} y={ySoc(t) + 4} textAnchor="end" className="solar-axis">{t}</text>
              </g>
            ))}
            {runs.map((run) => (
              <g key={run[0].i}>
                <path d={`${socPath(run)}L${x(run[run.length - 1].i + 0.5)},${ySoc(0)}L${x(run[0].i + 0.5)},${ySoc(0)}Z`} fill={SOC} opacity={0.14} />
                <path d={socPath(run)} fill="none" stroke={SOC} strokeWidth={2} strokeLinejoin="round" />
              </g>
            ))}

            <text x={0} y={wTop - 10} className="bat-panel">Vermogen (W): laden omhoog, leveren omlaag</text>
            {[wMax, 0, -wMax].map((t) => (
              <g key={t}>
                <line x1={L} x2={width - R} y1={yW(t)} y2={yW(t)} className={t === 0 ? 'bat-zero' : 'solar-grid'} />
                <text x={L - 8} y={yW(t) + 4} textAnchor="end" className="solar-axis">{fmt.int(Math.abs(t))}</text>
              </g>
            ))}
            {rows.map((r, i) =>
              r.w ? <rect key={r.t} x={x(i) + 0.5} width={barW} y={Math.min(yW(0), yW(r.w))} height={Math.abs(yW(r.w) - yW(0))} fill={r.w > 0 ? CHARGE : DELIVER} /> : null,
            )}

            {hasPrice && (
              <>
                <text x={0} y={pTop - 10} className="bat-panel">Stroomprijs (€ per kWh)</text>
                {[pTicks[0], pTicks[pTicks.length - 1]].map((t) => (
                  <g key={t}>
                    <line x1={L} x2={width - R} y1={yP(t)} y2={yP(t)} className="solar-grid" />
                    <text x={L - 8} y={yP(t) + 4} textAnchor="end" className="solar-axis">{fmt.tick(t)}</text>
                  </g>
                ))}
                <path d={pricePath} fill="none" className="bat-price" />
              </>
            )}
            {rows.map((r, i) => {
              if (i % 4 !== 0) return null;
              const hour = i / 4;
              const every = width < 520 ? 6 : 3;
              return hour % every === 0 ? (
                <text key={r.t} x={x(i)} y={bottom + 17} textAnchor={i === 0 ? 'start' : 'middle'} className="solar-axis">{timeFmt.format(r.t)}</text>
              ) : null;
            })}
            {hover !== null && <line x1={x(hover + 0.5)} x2={x(hover + 0.5)} y1={socTop} y2={bottom} className="bat-cross" />}
            {hover !== null && h?.soc != null && <circle cx={x(hover + 0.5)} cy={ySoc(h.soc)} r={4.5} fill={SOC} className="bat-dot" />}
          </svg>
        )}
        {h && hover !== null && (
          <Tooltip
            x={x(hover + 0.5)}
            containerWidth={width}
            title={`${timeFmt.format(h.t)} tot ${timeFmt.format(h.t + QUARTER)}`}
            rows={[
              { color: SOC, label: 'lading', value: h.soc === null ? '–' : `${fmt.int(h.soc)}%` },
              { color: h.w !== null && h.w < 0 ? DELIVER : CHARGE, label: h.w === null ? 'geen meting' : Math.abs(h.w) < REST_W ? 'in rust' : h.w > 0 ? 'laden' : 'leveren', value: h.w === null ? '–' : watt(h.w) },
              ...(h.price === null ? [] : [{ label: 'stroomprijs', value: fmt.perKwh(h.price) }]),
            ]}
          />
        )}
      </div>
      {!hasPrice && <p className="hint">De stroomprijs is alleen van vandaag bekend.</p>}
    </Card>
  );
}

/* ---------- per dag ---------- */

function DaysCard({ data }: { data: BatteryData }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const days = data.days.slice(width > 0 && width < 560 ? -14 : -30);
  const H = 190;
  const L = 48;
  const top = 10;
  const base = H - 26;
  const ticks = niceTicks(0, Math.max(1, ...days.map((d) => Math.max(d.inKwh, d.outKwh))), 3);
  const y = linear([0, ticks[ticks.length - 1]], [base, top]);
  const slot = Math.max(0, width - L - 8) / Math.max(1, days.length);
  const bw = Math.min(14, Math.max(2, (slot - 6) / 2));
  const every = Math.max(1, Math.ceil(56 / Math.max(1, slot)));
  // afgeronde bovenkant, vlak op de nullijn
  const bar = (bx: number, v: number) => {
    const r = Math.min(4, bw / 2, base - y(v));
    return `M${bx},${base}V${y(v) + r}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}V${base}Z`;
  };
  const h = hover !== null ? days[hover] : null;
  return (
    <Card
      title="Geladen en geleverd per dag"
      className="span-2"
      subtitle={`De laatste ${days.length === 1 ? 'dag' : `${days.length} dagen`}, gemeten aan het stopcontact. Het verschil is verlies, plus wat er nog in de batterij zit.`}
      table={
        <table>
          <thead>
            <tr><th>Dag</th><th>Geladen</th><th>Geleverd</th></tr>
          </thead>
          <tbody>
            {[...days].reverse().map((d) => (
              <tr key={d.d}>
                <td>{dateFmt.format(noon(d.d))}</td>
                <td>{fmt.kwh(d.inKwh)}</td>
                <td>{fmt.kwh(d.outKwh)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="bat-legend" aria-hidden="true">
        <span><i style={{ background: CHARGE }} />geladen</span>
        <span><i style={{ background: DELIVER }} />geleverd aan het huis</span>
      </div>
      <div ref={ref} className="bat-chart">
        {width > 0 && (
          <svg width={width} height={H} role="img" aria-label="Geladen en geleverd per dag in kWh" onPointerLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={L} x2={width - 8} y1={y(t)} y2={y(t)} className="solar-grid" />
                <text x={L - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">{fmt.tick(t)}</text>
              </g>
            ))}
            {days.map((d, i) => {
              const cx = L + (i + 0.5) * slot;
              return (
                <g key={d.d} opacity={hover === null || hover === i ? 1 : 0.5}>
                  {d.inKwh > 0 && <path d={bar(cx - bw - 1, d.inKwh)} fill={CHARGE} />}
                  {d.outKwh > 0 && <path d={bar(cx + 1, d.outKwh)} fill={DELIVER} />}
                  {(days.length - 1 - i) % every === 0 && <text x={cx} y={H - 8} textAnchor="middle" className="solar-axis">{dateFmt.format(noon(d.d))}</text>}
                  <rect x={L + i * slot} y={top} width={slot} height={H - top} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
        )}
        {h && hover !== null && (
          <Tooltip
            x={L + (hover + 0.5) * slot}
            containerWidth={width}
            title={longFmt.format(noon(h.d))}
            rows={[
              { color: CHARGE, label: 'geladen', value: fmt.kwh(h.inKwh) },
              { color: DELIVER, label: 'geleverd', value: fmt.kwh(h.outKwh) },
            ]}
          />
        )}
      </div>
    </Card>
  );
}

/* ---------- rendement per vermogen en stand-by ---------- */

/** minder dan dit per richting (kWh) zegt nog niets over het rendement */
const MIN_KWH = 0.3;
/** alleen om stand-by in euro's uit te drukken */
const STANDBY_PRICE = 0.25;

function MetingCard({ meting }: { meting: BatteryMeting }) {
  const rows = meting.classes.map((c) => {
    const charge = c.inAc >= MIN_KWH ? c.inDc / c.inAc : null;
    const deliver = c.outAc >= MIN_KWH && c.outDc > 0 ? c.outAc / c.outDc : null;
    return { ...c, label: c.to === null ? `vanaf ${fmt.int(c.from)} W` : `${fmt.int(c.from)} tot ${fmt.int(c.to)} W`, charge, deliver, both: charge !== null && deliver !== null ? charge * deliver : null };
  });
  const known = rows.filter((r) => r.both !== null);
  const low = known[0];
  const high = known.at(-1);
  const { hours, netW, accuW } = meting.standby;
  const total = netW === null ? null : netW + (accuW ?? 0);
  const yearKwh = total === null ? 0 : (total * 8760) / 1000;
  const pctOr = (v: number | null) => (v === null ? 'te weinig data' : fmt.pct(v));
  return (
    <Card
      title="Rendement per vermogen en stand-by"
      className="span-2"
      subtitle={`Over de laatste ${meting.days === 1 ? 'dag' : `${meting.days} dagen`}: hoeveel van de stroom de omvormer overhoudt na laden en weer leveren.`}
      table={
        <table>
          <thead>
            <tr><th>Vermogen</th><th>Laden</th><th>Leveren</th><th>Heen en terug</th><th>Geladen</th><th>Geleverd</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.from}>
                <td>{r.label}</td>
                <td>{pctOr(r.charge)}</td>
                <td>{pctOr(r.deliver)}</td>
                <td>{pctOr(r.both)}</td>
                <td>{fmt.kwh(r.inAc)}</td>
                <td>{fmt.kwh(r.outAc)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="bat-meting">
        <div>
          {rows.length === 0 && <p className="hint">Nog geen metingen. Blijft dit zo terwijl de batterij wel laadt en levert, dan meldt hij het vermogen van de accu niet.</p>}
          {rows.length > 0 && (
            <ul className="bat-eff">
              {rows.map((r) => (
                <li key={r.from}>
                  <span className="bat-eff-label">{r.label}</span>
                  <span className="bat-eff-track" aria-hidden="true">{r.both !== null && <i style={{ width: `${Math.min(100, r.both * 100)}%` }} />}</span>
                  <span className={r.both === null ? 'bat-eff-none' : 'bat-eff-value'}>{r.both === null ? 'te weinig data' : fmt.pct(r.both)}</span>
                  <span className="bat-eff-sub">{fmt.kwh(r.inAc)} geladen, {fmt.kwh(r.outAc)} geleverd</span>
                </li>
              ))}
            </ul>
          )}
          {low && high && low !== high && (
            <p className="bat-line">
              Van elke kWh die erin gaat, komt {fmt.pct(high.both ?? 0)} terug bij {high.label}, en {fmt.pct(low.both ?? 0)} bij {low.label}.
            </p>
          )}
        </div>
        <div className="bat-tile bat-standby">
          <span className="bat-tile-label">Stand-by</span>
          <span className="bat-tile-value">{total === null ? 'nog te weinig data' : `${fmt.one(total)} W`}</span>
          {total === null ? (
            <span className="bat-tile-sub">Verschijnt na een uur in rust.</span>
          ) : (
            <>
              <span className="bat-tile-sub">
                {fmt.one(netW ?? 0)} W uit het net, {accuW === null ? 'uit de accu nog onbekend (vraagt een rustperiode van ruim 3 uur)' : `${fmt.one(accuW)} W uit de accu`}
              </span>
              <span className="bat-tile-sub">
                Een heel jaar in rust: {fmt.int(yearKwh)} kWh, ongeveer {fmt.eur(yearKwh * STANDBY_PRICE)} bij {fmt.eur2(STANDBY_PRICE)} per kWh
              </span>
              <span className="bat-tile-sub">Gemeten over {fmt.int(hours)} uur in rust</span>
              {total >= 20 && <span className="bat-tile-sub"><strong>Dit is hoog.</strong> Controleer in de Indevolt-app of de noodstroom echt uit staat.</span>}
            </>
          )}
        </div>
      </div>
      <p className="hint">
        Dit is wat de batterij zelf meldt over zijn omvormer; het kleine verlies in de accucellen zit er niet in. Het tegeltje Rendement bovenaan telt alles mee, ook stand-by. Controleer de cijfers de eerste weken met een losse kWh-meter.
      </p>
    </Card>
  );
}

/* ---------- pagina ---------- */

export function BatteryPage({ vasteDeel }: { /** opslag en energiebelasting per kWh incl. BTW, bovenop de beursprijs */ vasteDeel: number }) {
  const fetcher = useCallback(() => api.batterij(), []);
  const { data: real, error } = usePoll<BatteryData>(fetcher, 10_000);
  const minute = useNow(60_000);
  const [season, setSeason] = useState<ExampleSeason>('nu');
  const example = real !== null && !real.configured;
  const data = useMemo(() => (example ? exampleBattery(exampleTime(season, minute)) : real), [example, season, minute, real]);

  if (!data) return <Card title="Thuisbatterij" className="span-2"><p className="hint">{error ? `Gegevens ophalen lukt niet: ${error}` : 'Gegevens ophalen…'}</p></Card>;

  return (
    <>
      {example && (
        <section className="bat-example span-2" aria-label="Voorbeelddata">
          <div>
            <strong>Voorbeelddata</strong>
            <p>Er is nog geen batterij gekoppeld. Alle cijfers op deze pagina zijn verzonnen, voor een batterij van 4 kWh in een voorbeeldhuis.</p>
          </div>
          <Segmented<ExampleSeason>
            value={season}
            options={[
              { value: 'nu', label: 'Vandaag' },
              { value: 'zomer', label: 'Zomerdag' },
            ]}
            onChange={setSeason}
          />
        </section>
      )}
      {!example && error && <p className="error-line span-2">Gegevens ophalen lukt niet: {error}</p>}
      <Hero data={data} />
      {data.quarters.w.length > 0 && <DayCard data={data} vasteDeel={vasteDeel} />}
      {data.meting && <MetingCard meting={data.meting} />}
      {data.days.length > 0 && <DaysCard data={data} />}
      {example && (
        <Card title="De batterij koppelen" className="span-2" subtitle="Zodra dit is ingesteld, maakt het voorbeeld plaats voor je eigen metingen.">
          <ol className="bat-steps">
            <li>Sluit de batterij met een netwerkkabel aan en geef hem in je router een vast IP-adres.</li>
            <li>Zet in de Indevolt-app de lokale API aan.</li>
            <li>Vul het IP-adres in als <code>INDEVOLT_HOST</code> in je <code>.env</code> en herstart het dashboard en de collector.</li>
          </ol>
          <p className="hint">Het dashboard leest de batterij alleen uit. Aansturen zit er nog niet in: de batterij regelt zichzelf, via de Indevolt-app en zijn eigen P1-meter.</p>
        </Card>
      )}
      {!example && data.since && <p className="hint span-2">Gemeten sinds {longFmt.format(data.since)}.</p>}
    </>
  );
}
