import { useCallback, useMemo, useState } from 'react';
import { api, type DryerData } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { Segmented } from './controls';
import { fmt, niceTicks } from './charts/scale';
import '../styles/dryer.css';

/*
 * AEG-wasdroger: of hij draait, hoe vaak hij draait en wat dat ongeveer kost aan stroom. Of hij draait en hoe vaak komt uit de
 * droger zelf (Electrolux-API). Het verbruik is een schatting uit de P1-meter, want de droger meldt geen energie: het
 * vermogen dat de fase tijdens de beurt meer toont dan in de rustige minuten ervoor en erna. Dat staat overal als schatting.
 */

const TZ = 'Europe/Amsterdam';
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dayKey = (ms: number) => dayFmt.format(ms);
const addDay = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const mondayOf = (d: string) => addDay(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
const shortDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const dur = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} u ${String(Math.round(min % 60)).padStart(2, '0')} min` : `${Math.round(min)} min`);
const nl1 = (v: number) => fmt.one(v);

const STATES: Record<string, string> = {
  RUNNING: 'Draait',
  PAUSED: 'Gepauzeerd',
  IDLE: 'Klaar voor gebruik',
  OFF: 'Uit',
  END_OF_CYCLE: 'Beurt klaar',
  READY_TO_START: 'Klaar om te starten',
  DELAYED_START: 'Uitgestelde start',
};
const PHASES: Record<string, string> = { DRY: 'drogen', COOL: 'afkoelen', ANTICREASE: 'anti-kreuk' };
const programName = (p: string | null) => (p ? p.replace(/^MY_DRY_PR_/, '').replace(/_/g, ' ').toLowerCase() : null);

type Grain = 'dag' | 'week' | 'maand';
type Metric = 'beurten' | 'kwh';
interface Bucket {
  key: string;
  label: string;
  seen: number;
  unseen: number;
  kwh: number;
  /** beurten in dit vak zonder schatting, die dus niet in kwh zitten */
  noEst: number;
}

interface Period {
  label: string;
  n: number;
  unseen: number;
  kwh: number;
  noEst: number;
}

function build(data: DryerData) {
  const keyOf = (ms: number, g: Grain | 'jaar') => {
    const d = dayKey(ms);
    return g === 'dag' ? d : g === 'week' ? mondayOf(d) : g === 'maand' ? d.slice(0, 7) : d.slice(0, 4);
  };
  const add = (map: Map<string, Bucket>, key: string, label: string) => {
    let b = map.get(key);
    if (!b) map.set(key, (b = { key, label, seen: 0, unseen: 0, kwh: 0, noEst: 0 }));
    return b;
  };
  const maps = { dag: new Map<string, Bucket>(), week: new Map<string, Bucket>(), maand: new Map<string, Bucket>(), jaar: new Map<string, Bucket>() };
  const label = (g: Grain | 'jaar', k: string) => (g === 'dag' ? shortDate(k) : g === 'week' ? shortDate(k) : g === 'maand' ? `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(2, 4)}` : k);
  for (const c of data.cycles) {
    for (const g of ['dag', 'week', 'maand', 'jaar'] as const) {
      const k = keyOf(c.start, g);
      const b = add(maps[g], k, label(g, k));
      b.seen++;
      if (c.kwh !== null) b.kwh += c.kwh;
      else if (c.end !== null) b.noEst++;
    }
  }
  for (const u of data.unseen) {
    for (const g of ['dag', 'week', 'maand', 'jaar'] as const) {
      const k = keyOf(u.t, g);
      add(maps[g], k, label(g, k)).unseen += u.n;
    }
  }
  const today = dayKey(Date.now());
  // reeks met lege vakken erbij, de laatste N van die korrel
  const series = (g: Grain, count: number): Bucket[] => {
    const out: Bucket[] = [];
    let cursor = g === 'dag' ? today : g === 'week' ? mondayOf(today) : `${today.slice(0, 7)}-01`;
    for (let i = 0; i < count; i++) {
      const k = g === 'maand' ? cursor.slice(0, 7) : cursor;
      out.unshift(maps[g].get(k) ?? { key: k, label: label(g, k), seen: 0, unseen: 0, kwh: 0, noEst: 0 });
      cursor = g === 'dag' ? addDay(cursor, -1) : g === 'week' ? addDay(cursor, -7) : new Date(Date.UTC(Number(cursor.slice(0, 4)), Number(cursor.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10);
    }
    return out;
  };
  const per = (label: string, g: Grain | 'jaar', key: string): Period => {
    const b = maps[g].get(key);
    return { label, n: b?.seen ?? 0, unseen: b?.unseen ?? 0, kwh: b?.kwh ?? 0, noEst: b?.noEst ?? 0 };
  };
  const periods: Period[] = [
    per('Vandaag', 'dag', today),
    per('Deze week', 'week', mondayOf(today)),
    per('Deze maand', 'maand', today.slice(0, 7)),
    per('Dit jaar', 'jaar', today.slice(0, 4)),
  ];
  return { series, periods };
}

export function DryerCard() {
  const fetchDryer = useCallback(() => api.droger(), []);
  const { data, error } = usePoll<DryerData>(fetchDryer, 30_000);
  const [grain, setGrain] = useState<Grain>('dag');
  const [metric, setMetric] = useState<Metric>('beurten');
  const [hover, setHover] = useState<number | null>(null);
  const model = useMemo(() => (data ? build(data) : null), [data]);
  const title = 'Wasdroger';

  if (!data || !model) return <Card title={title} id="droger" className="span-2"><p className="hint">{error ?? 'Gegevens ophalen…'}</p></Card>;
  if (!data.configured) {
    return (
      <Card title={title} id="droger" className="span-2">
        <p className="hint">
          De droger is nog niet gekoppeld. Maak op developer.electrolux.one een API-sleutel en een token aan met je AEG-account en zet ze als AEG_API_KEY, AEG_ACCESS_TOKEN en AEG_REFRESH_TOKEN in je lokale .env. Zie de README.
        </p>
      </Card>
    );
  }

  const now = data.now;
  const days = data.since && now ? Math.max(1, Math.round((now.t - data.since) / 86_400_000)) : 0;
  const total = data.cycles.length + data.unseen.reduce((s, u) => s + u.n, 0);
  const statusClass = !now || now.stale || !now.connected ? 'off' : now.running ? 'on' : 'idle';
  const statusText = !now ? 'Nog geen meting' : now.stale ? 'Geen recente meting' : !now.connected ? 'Droger niet verbonden' : now.running ? (STATES[now.state ?? ''] ?? 'Draait') : (STATES[now.state ?? ''] ?? now.state ?? 'Onbekend');
  const phase = now?.running && now.phase ? PHASES[now.phase] : null;
  const elapsed = now?.running && now.since ? (now.t - now.since) / 60_000 : null;

  const series = model.series(grain, grain === 'dag' ? 14 : grain === 'week' ? 12 : 12);
  const vals = series.map((b) => (metric === 'beurten' ? b.seen + b.unseen : b.kwh));
  const ticks = niceTicks(0, Math.max(...vals, metric === 'beurten' ? 2 : 1), 4);
  const yMax = ticks[ticks.length - 1];
  const W = 760;
  const H = 220;
  const PAD = { l: 44, r: 10, t: 12, b: 28 };
  const slot = (W - PAD.l - PAD.r) / series.length;
  const bw = Math.min(40, slot * 0.7);
  const y = (v: number) => PAD.t + (1 - v / yMax) * (H - PAD.t - PAD.b);
  const hb = hover !== null ? series[hover] : null;
  const last = data.cycles.slice(-6).reverse();
  const withEst = data.cycles.filter((c) => c.kwh !== null).length;

  return (
    <Card
      title={title}
      id="droger"
      className="span-2"
      subtitle={`AEG${data.model ? ` ${data.model}` : ''}. Of hij draait en hoe vaak komt van de droger zelf; het verbruik is een schatting uit de P1-meter.`}
    >
      <div className="dryer-status">
        <span className={`dryer-pill ${statusClass}`}>{statusText}</span>
        <div className="dryer-status-text">
          {now?.running ? (
            <>
              {programName(now.program) && <strong>{programName(now.program)}</strong>}
              {phase && <> · {phase}</>}
              {elapsed !== null && <> · {dur(elapsed)} bezig</>}
              {now.remainingMin !== null && <> · nog ongeveer {dur(now.remainingMin)}</>}
              <br />
              {data.live ? (
                <>
                  <strong>≈ {nl1(data.live.w / 1000)} kW</strong> geschat uit fase {data.live.fase} van de P1-meter <span className="dryer-tag">schatting</span>
                </>
              ) : (
                <>Het vermogen is nog niet te schatten: er zijn eerst een paar minuten P1-meting nodig, en een rustige periode ervoor.</>
              )}
            </>
          ) : now ? (
            <>
              {now.door === 'OPEN' ? 'Deur open' : now.door === 'CLOSED' ? 'Deur dicht' : null}
              {programName(now.program) && <> · gekozen programma: {programName(now.program)}</>}
              {data.cycles.at(-1)?.end ? <> · laatste beurt eindigde om {timeFmt.format(data.cycles.at(-1)?.end as number)} op {shortDate(dayKey(data.cycles.at(-1)?.end as number))}</> : null}
            </>
          ) : null}
          {data.error && <div className="dryer-error">{data.error}</div>}
          {now?.stale && !data.error && <div className="dryer-error">De laatste meting is van {timeFmt.format(now.t)} op {shortDate(dayKey(now.t))}. Draait het dashboard of de collector niet, of slaapt de laptop?</div>}
        </div>
      </div>

      <div className="dryer-tiles">
        {model.periods.map((p) => (
          <div key={p.label} className="dryer-tile">
            <div className="dryer-tile-label">{p.label}</div>
            <div className="dryer-tile-value">
              {p.n + p.unseen} <span>{p.n + p.unseen === 1 ? 'beurt' : 'beurten'}</span>
            </div>
            <div className="dryer-tile-sub">
              {p.kwh > 0 ? <>≈ {nl1(p.kwh)} kWh</> : p.n > 0 ? 'geen schatting' : ' '}
              {p.unseen > 0 && <> · {p.unseen} niet gezien</>}
              {p.noEst > 0 && p.kwh > 0 && <> · {p.noEst} zonder schatting</>}
            </div>
          </div>
        ))}
      </div>

      <div className="dryer-controls">
        <Segmented<Grain>
          label="Per"
          value={grain}
          options={[
            { value: 'dag', label: 'Dag' },
            { value: 'week', label: 'Week' },
            { value: 'maand', label: 'Maand' },
          ]}
          onChange={setGrain}
        />
        <Segmented<Metric>
          label="Toon"
          value={metric}
          options={[
            { value: 'beurten', label: 'Beurten' },
            { value: 'kwh', label: 'kWh (schatting)' },
          ]}
          onChange={setMetric}
        />
      </div>
      <div className="solar-readout" aria-live="polite">
        {hb ? (
          <>
            <strong>{hb.label}</strong>: {hb.seen + hb.unseen} {hb.seen + hb.unseen === 1 ? 'beurt' : 'beurten'}
            {hb.unseen > 0 && ` (waarvan ${hb.unseen} niet gezien)`}
            {hb.kwh > 0 ? ` · ≈ ${nl1(hb.kwh)} kWh geschat` : ''}
            {hb.noEst > 0 ? ` · ${hb.noEst} zonder schatting` : ''}
          </>
        ) : (
          <>Beweeg over een kolom voor de details.</>
        )}
      </div>
      <svg className="dryer-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Droogbeurten per periode" onMouseLeave={() => setHover(null)}>
        <defs>
          <pattern id="dryer-unseen" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--series-1)" opacity="0.12" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--series-1)" strokeWidth="2" opacity="0.8" />
          </pattern>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {metric === 'kwh' ? nl1(t) : fmt.int(t)}
            </text>
          </g>
        ))}
        {series.map((b, i) => {
          const x = PAD.l + i * slot + (slot - bw) / 2;
          const h = (v: number) => y(0) - y(v);
          return (
            <g key={b.key} opacity={hover === null || hover === i ? 1 : 0.55}>
              {metric === 'beurten' ? (
                <>
                  {b.seen > 0 && <rect x={x} y={y(b.seen)} width={bw} height={h(b.seen)} fill="var(--series-1)" rx={2} />}
                  {b.unseen > 0 && <rect x={x} y={y(b.seen + b.unseen)} width={bw} height={h(b.unseen)} fill="url(#dryer-unseen)" rx={2} />}
                </>
              ) : (
                b.kwh > 0 && <rect x={x} y={y(b.kwh)} width={bw} height={h(b.kwh)} fill="var(--series-1)" rx={2} />
              )}
              {(grain !== 'dag' || i % 2 === series.length % 2 || series.length <= 8) && (
                <text x={x + bw / 2} y={H - 10} textAnchor="middle" className="solar-axis">
                  {b.label}
                </text>
              )}
              <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={H - PAD.t - PAD.b} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      <div className="heat-legend" aria-hidden="true">
        <span>
          <i style={{ background: 'var(--series-1)' }} />
          {metric === 'beurten' ? 'gezien draaien' : 'geschat verbruik per beurt'}
        </span>
        {metric === 'beurten' && (
          <span>
            <i className="dryer-legend-unseen" />
            geteld door de droger, maar niet gezien (geen meting op dat moment)
          </span>
        )}
      </div>

      {last.length > 0 && (
        <table className="dryer-table">
          <thead>
            <tr>
              <th>Beurt</th>
              <th>Duur</th>
              <th>Programma</th>
              <th>Verbruik (schatting)</th>
            </tr>
          </thead>
          <tbody>
            {last.map((c) => (
              <tr key={c.start}>
                <td>
                  {shortDate(dayKey(c.start))} {timeFmt.format(c.start)}
                </td>
                <td>{c.end ? dur((c.end - c.start) / 60_000) : 'bezig'}</td>
                <td>{programName(c.program) ?? '–'}</td>
                <td>
                  {c.kwh !== null ? (
                    <>
                      ≈ {fmt.one(c.kwh)} kWh · {fmt.int(c.avgW ?? 0)} W gemiddeld <span className="dryer-tag">{c.q === 'goed' ? 'redelijk zeker' : 'ruw'}</span>
                    </>
                  ) : c.end ? (
                    'niet te schatten'
                  ) : (
                    'loopt nog'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="hint">
        {data.since ? `Het dashboard meet de droger sinds ${shortDate(dayKey(data.since))} (${days} ${days === 1 ? 'dag' : 'dagen'}); wat daarvoor draaide is niet op te halen. ` : ''}
        {data.lifetime !== null && `De droger zelf telt ${fmt.int(data.lifetime)} beurten sinds de aanschaf. `}
        {total > 0 ? `Sinds de start zag ik ${total} ${total === 1 ? 'beurt' : 'beurten'}, waarvan ${withEst} met een verbruiksschatting. ` : 'Er is sinds de start nog geen beurt gezien. '}
        De droger meldt zelf geen energie of vermogen. De schatting neemt het gemiddelde vermogen van de fase die tijdens de beurt het meest stijgt en haalt daar de rustige minuten voor en na af. Draaien er tegelijk radiatoren, boiler of de inductieplaat op die fase,
        dan kan de schatting te hoog uitvallen; &lsquo;ruw&rsquo; betekent dat er minder P1-minuten waren of een kleiner verschil. Voor een echte meting is een slimme stekker met energiemeting nodig.
      </p>
    </Card>
  );
}
