import { useCallback, useMemo, useState } from 'react';
import { api, type AdaxData, type AdaxMinutesData, type AdaxQuartersData } from '../lib/api';
import { useNow, usePoll } from '../lib/usePoll';
import { Card } from './Card';
import { StackedColumns } from './charts/StackedColumns';
import { fmt, niceTicks } from './charts/scale';
import '../styles/solar.css';
import '../styles/heating.css';

/*
 * Pagina Verwarming: het verbruik van de Adax-radiatoren per kwartier en per uur, met de kamertemperatuur erbij.
 * Alles komt uit onze eigen metingen van de Adax-cloud (data/adax/). Adax zelf geeft alleen dagtotalen van de laatste week;
 * elk kwartier dat we niet gemeten hebben blijft daarom zichtbaar als gat, en de dagtotalen van Adax worden ernaast gelegd.
 */

const TZ = 'Europe/Amsterdam';
const Q = 15 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--comp-1)', 'var(--comp-2)'];
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
const dayName = (key: string, o: Intl.DateTimeFormatOptions) => new Date(`${key}T12:00:00Z`).toLocaleDateString('nl-NL', { ...o, timeZone: 'UTC' });
const longDate = (key: string) => dayName(key, { weekday: 'long', day: 'numeric', month: 'long' });
const clock = (ms: number) => new Date(ms).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const kw = (wh: number, hours: number) => wh / hours / 1000;
const fmtKw = (v: number) => `${v.toFixed(v < 10 ? 2 : 1).replace('.', ',')} kW`;
const fmtTemp = (v: number) => `${v.toFixed(1).replace('.', ',')} °C`;

interface RoomData {
  id: string;
  naam: string;
  color: string;
  wh: Array<number | null>;
  st: string;
  /** schatting (Wh) voor kwartieren zonder meting; los van wh, nooit allebei */
  est: Array<number | null>;
  es: string;
  temp: Array<number | null>;
  doel: Array<number | null>;
  /** totaal van wat we per kwartier gemeten hebben (Wh) */
  total: number;
}

interface Day {
  key: string;
  /** eerste kwartier (index) en eerste kwartier van de volgende dag */
  a: number;
  b: number;
  /** wat we per kwartier hebben, in kWh */
  kwh: number;
  /** kwartieren waarvan we de waarde kennen, en waarvan die direct gemeten is */
  known: number;
  measured: number;
  /** kwartieren die voorbij zijn (een lopende dag is nog niet vol) */
  expected: number;
  /** schatting voor kwartieren zonder meting (kWh, over alle ruimtes) en het aantal kwartieren met een schatting */
  est: number;
  estQ: number;
}

interface Model {
  from: number;
  n: number;
  /** index van het lopende kwartier */
  nowIdx: number;
  rooms: RoomData[];
  /** lokale uur van elk kwartier (0-23) en of het kwartier het eerste van het uur is */
  hour: Uint8Array;
  firstOfHour: Uint8Array;
  dayKey: string[];
  days: Day[];
  byDay: Map<string, Day>;
  /** kwartier-index van het begin van het uur h op een dag */
  hourStart: (d: Day, h: number) => number;
}

function buildModel(q: AdaxQuartersData, now: number): Model | null {
  if (!q.rooms.length || q.n === 0) return null;
  const rooms: RoomData[] = q.rooms
    .map((r) => ({ ...r, color: '', total: r.wh.reduce<number>((s, v) => s + (v ?? 0), 0) }))
    .sort((a, b) => b.total - a.total)
    .map((r, i) => ({ ...r, color: COLORS[i % COLORS.length] }));
  const n = q.n;
  const hour = new Uint8Array(n);
  const firstOfHour = new Uint8Array(n);
  const dayKey: string[] = new Array(n);
  let lastHourStart = -1;
  let cached = '';
  for (let i = 0; i < n; i++) {
    const t = q.from + i * Q;
    const hs = Math.floor(t / HOUR) * HOUR;
    if (hs !== lastHourStart) {
      cached = stamp.format(hs); // "jjjj-mm-dd uu"
      lastHourStart = hs;
    }
    dayKey[i] = cached.slice(0, 10);
    hour[i] = Number(cached.slice(11, 13));
    firstOfHour[i] = t === hs ? 1 : 0;
  }
  const nowIdx = Math.floor((now - q.from) / Q);
  const days: Day[] = [];
  let a = 0;
  for (let i = 1; i <= n; i++) {
    if (i < n && dayKey[i] === dayKey[a]) continue;
    const d: Day = { key: dayKey[a], a, b: i, kwh: 0, known: 0, measured: 0, expected: Math.max(0, Math.min(i, nowIdx) - a), est: 0, estQ: 0 };
    for (let j = a; j < i; j++) {
      let anyEst = false;
      for (const r of rooms) {
        const e = r.est[j];
        if (r.wh[j] === null && e !== null) {
          d.est += e / 1000;
          anyEst = true;
        }
      }
      if (anyEst) d.estQ++;
      let all = true;
      let exact = true;
      let sum = 0;
      for (const r of rooms) {
        if (r.wh[j] === null) all = false;
        else sum += r.wh[j] as number;
        if (r.st[j] !== 'm') exact = false;
      }
      // gemeten kWh telt per ruimte mee, ook als een andere ruimte dat kwartier ontbreekt, zodat gemeten plus geschat het dagtotaal geeft
      d.kwh += sum / 1000;
      if (all) {
        d.known++;
        if (exact) d.measured++;
      }
    }
    days.push(d);
    a = i;
  }
  const byDay = new Map(days.map((d) => [d.key, d]));
  const hourStart = (d: Day, h: number) => {
    for (let i = d.a; i < d.b; i++) if (hour[i] === h && firstOfHour[i]) return i;
    return -1;
  };
  return { from: q.from, n, nowIdx, rooms, hour, firstOfHour, dayKey, days, byDay, hourStart };
}

/** Dagtotalen van Adax zelf (04:00 tot 04:00), per datum van het begin. Alleen dagen waarvoor alle ruimtes een waarde hebben. */
function adaxDayTotals(adax: AdaxData | null, now: number): Map<string, { start: number; wh: number }> {
  const out = new Map<string, { start: number; wh: number }>();
  if (!adax) return out;
  const sums = new Map<number, { wh: number; n: number }>();
  for (const r of adax.rooms) for (const [t, wh] of r.uren) sums.set(t, { wh: (sums.get(t)?.wh ?? 0) + wh, n: (sums.get(t)?.n ?? 0) + 1 });
  for (const [t, s] of sums) {
    if (s.n < adax.rooms.filter((r) => r.uren.length).length || t + DAY > now) continue;
    out.set(stamp.format(t).slice(0, 10), { start: t, wh: s.wh });
  }
  return out;
}

/** Wat onze kwartieren in een venster van 24 uur bij elkaar optellen (Wh), over alle ruimtes. */
function ourWindow(m: Model, start: number): { wh: number; known: number; total: number; measured: number; est: number } {
  const i0 = Math.round((start - m.from) / Q);
  let measured = 0;
  let est = 0;
  let wh = 0;
  let known = 0;
  let total = 0;
  for (let i = Math.max(0, i0); i < Math.min(m.n, i0 + 96); i++) {
    total++;
    let all = true;
    let sum = 0;
    for (const r of m.rooms) {
      if (r.wh[i] === null) {
        all = false;
        est += r.est[i] ?? 0;
      } else {
        sum += r.wh[i] as number;
        measured += r.wh[i] as number;
      }
    }
    if (all) {
      known++;
      wh += sum;
    }
  }
  return { wh, known, total, measured, est };
}

/** Achtergrond van een dagdeel; niet verder dan 70% oranje, zodat het getal erop leesbaar blijft in licht en donker. */
const partColor = (t: number) => `color-mix(in srgb, var(--sun-deep) ${Math.round(4 + 66 * Math.max(0, Math.min(1, t)))}%, var(--sun-empty))`;

/* ---------- nu ---------- */

function NowCard({ m, adaxTotals, lastSample, now }: { m: Model; adaxTotals: Map<string, { start: number; wh: number }>; lastSample: number | null; now: number }) {
  const recent = [...adaxTotals.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-7);
  const avgDay = recent.length ? recent.reduce((s, [, v]) => s + v.wh, 0) / recent.length / 1000 : null;
  const today = m.days[m.days.length - 1];
  const age = lastSample ? Math.round((now - lastSample) / 60_000) : null;
  return (
    <section className="card heat-hero">
      <div className="heat-hero-big">
        <span className="solar-eyebrow">Gemiddeld per dag, laatste {recent.length || 7} volle dagen</span>
        <span className="heat-hero-number">
          {avgDay === null ? '–' : fmt.one(avgDay)}
          <small> kWh</small>
        </span>
        <div className="solar-hero-facts">
          <span>
            Vandaag tot nu <strong>{today ? fmt.kwh(today.kwh) : '–'}</strong> per kwartier gemeten
          </span>
          {age !== null && (
            <span>
              Laatste meting <strong>{age < 2 ? 'zojuist' : age < 90 ? `${age} min geleden` : clock(lastSample ?? now)}</strong>
            </span>
          )}
        </div>
      </div>
      <div className="heat-rooms">
        {m.rooms.map((r) => {
          let temp: number | null = null;
          let doel: number | null = null;
          let power: number | null = null;
          for (let i = Math.min(m.n - 1, m.nowIdx); i >= Math.max(0, m.nowIdx - 3); i--) {
            if (temp === null && r.temp[i] !== null) {
              temp = r.temp[i];
              doel = r.doel[i];
            }
            if (power === null && r.wh[i] !== null) power = kw(r.wh[i] as number, 0.25);
          }
          return (
            <div key={r.id} className="heat-room">
              <span className="heat-room-name">
                <i style={{ background: r.color }} aria-hidden="true" />
                {r.naam}
              </span>
              <strong>{temp === null ? '–' : fmtTemp(temp)}</strong>
              <span className="heat-room-sub">{doel === null ? 'temperatuur wordt nu bijgehouden' : `ingesteld op ${fmtTemp(doel)}`}</span>
              <span className="heat-room-sub">{power === null ? 'nog geen recent kwartier' : `laatste kwartier ${fmtKw(power)}`}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- verbruik per dag ---------- */

export interface HeatingPrices {
  /** gemiddelde prijs per kWh in je huidige contract, incl. belasting */
  vast: number;
  /** eerste dag (jjjj-mm-dd) van het dynamische contract; vanaf dan rekenen we met uurprijzen */
  dynVanaf?: string;
  /** opslag en energiebelasting per kWh incl. BTW, bovenop de beursprijs */
  dynVast: number;
}

interface HeatDay {
  key: string;
  /** kWh per ruimte; null = Adax gaf voor deze dag geen totaal */
  kwh: number[] | null;
  /** euro per ruimte; null = geen verbruik of (nog) geen prijs bekend */
  eur: number[] | null;
  running: boolean;
}

const sumOf = (v: number[]) => v.reduce((a, b) => a + b, 0);
/** Waarde voor een dag zonder gegevens: telt niet mee in de kolommen en verschijnt als streepje. */
const MISSING = -1;

function DaysCard({ m, adax, prices, now }: { m: Model; adax: AdaxData; prices: HeatingPrices; now: number }) {
  const [span, setSpan] = useState<14 | 30 | 90>(30);
  const [unit, setUnit] = useState<'kwh' | 'eur'>('kwh');
  const today = stamp.format(now).slice(0, 10);
  const dynFrom = prices.dynVanaf && prices.dynVanaf <= today ? Date.parse(`${prices.dynVanaf}T00:00:00Z`) : null;
  const fetchHours = useCallback(() => (dynFrom === null ? Promise.resolve({ prices: [] }) : api.priceHours(dynFrom)), [dynFrom]);
  const hourPrices = usePoll(fetchHours, 60 * 60_000);

  const days = useMemo<HeatDay[]>(() => {
    const spot = new Map(hourPrices.data?.prices ?? []);
    const rooms = m.rooms.map((r) => ({
      totals: new Map((adax.rooms.find((x) => x.id === r.id)?.uren ?? []).map(([t, wh]) => [stamp.format(t).slice(0, 10), { t, wh }] as const)),
      hours: new Map(adax.uur.find((x) => x.id === r.id)?.punten ?? []),
    }));
    const keys = rooms.flatMap((r) => [...r.totals.keys()]).sort();
    if (!keys.length) return [];
    /** gemiddelde dynamische prijs van een ruimte op een dag, gewogen naar het verbruik per uur als we dat grotendeels kennen */
    const dynPrice = (t0: number, total: number, hours: Map<number, number>): number | null => {
      let flat = 0;
      let n = 0;
      let cost = 0;
      let wh = 0;
      for (let t = t0; t < t0 + DAY; t += HOUR) {
        const p = spot.get(t);
        if (p === undefined) continue;
        flat += p;
        n++;
        const w = hours.get(t) ?? 0;
        cost += w * p;
        wh += w;
      }
      if (!n) return null;
      return (wh > 0 && wh >= total * 0.5 ? cost / wh : flat / n) * 1.21 + prices.dynVast;
    };
    const out: HeatDay[] = [];
    const last = keys[keys.length - 1];
    for (let t = Date.parse(`${keys[0]}T12:00:00Z`); ; t += DAY) {
      const key = new Date(t).toISOString().slice(0, 10);
      if (key > last) break;
      const found = rooms.map((r) => r.totals.get(key));
      if (found.some((f) => f === undefined)) {
        out.push({ key, kwh: null, eur: null, running: false });
        continue;
      }
      const kwh = found.map((f) => f!.wh / 1000);
      const perKwh = found.map((f, i) => (prices.dynVanaf && key >= prices.dynVanaf ? dynPrice(f!.t, f!.wh, rooms[i].hours) : prices.vast));
      out.push({ key, kwh, eur: perKwh.some((p) => p === null) ? null : kwh.map((v, i) => v * perKwh[i]!), running: found[0]!.t + DAY > now });
    }
    return out;
  }, [m, adax, prices.vast, prices.dynVanaf, prices.dynVast, hourPrices.data, now]);

  const shown = days.slice(-span);
  const pick = (d: HeatDay) => (unit === 'kwh' ? d.kwh : d.eur);
  const full = shown.filter((d) => !d.running && pick(d) !== null);
  if (!full.length) return null;
  const val = (d: HeatDay) => sumOf(pick(d)!);
  const show = (v: number) => (unit === 'kwh' ? fmt.kwh(v) : fmt.eur2(v));
  /** hetzelfde in de andere eenheid */
  const other = (kwh: number, eur: number | null) => (unit === 'kwh' ? (eur === null ? 'prijs nog niet bekend' : fmt.eur2(eur)) : fmt.kwh(kwh));
  const total = full.reduce((s, d) => s + val(d), 0);
  const totalKwh = full.reduce((s, d) => s + sumOf(d.kwh!), 0);
  const totalEur = full.every((d) => d.eur !== null) ? full.reduce((s, d) => s + sumOf(d.eur!), 0) : null;
  const max = full.reduce((a, b) => (val(b) > val(a) ? b : a));
  const min = full.reduce((a, b) => (val(b) < val(a) ? b : a));
  const date = (d: HeatDay) => dayName(d.key, { weekday: 'short', day: 'numeric', month: 'short' });
  const missing = shown.filter((d) => d.kwh === null).length;
  const hasDyn = !!prices.dynVanaf && shown.some((d) => d.key >= prices.dynVanaf!);
  const hasFixed = !prices.dynVanaf || shown.some((d) => d.key < prices.dynVanaf!);
  const stats = [
    { k: 'Gemiddeld per dag', v: show(total / full.length), sub: other(totalKwh / full.length, totalEur === null ? null : totalEur / full.length) },
    { k: unit === 'kwh' ? 'Meeste verbruik' : 'Duurste dag', v: show(val(max)), sub: `${date(max)} · ${other(sumOf(max.kwh!), max.eur && sumOf(max.eur))}` },
    { k: unit === 'kwh' ? 'Minste verbruik' : 'Goedkoopste dag', v: show(val(min)), sub: `${date(min)} · ${other(sumOf(min.kwh!), min.eur && sumOf(min.eur))}` },
    { k: `Samen, ${full.length} dagen`, v: show(total), sub: other(totalKwh, totalEur) },
  ];

  return (
    <Card
      id="verwarming-per-dag"
      title="Verbruik per dag"
      subtitle="Elke balk is een dag, gesplitst per radiator. Dit zijn de dagtotalen van Adax zelf, van 04:00 tot 04:00."
      actions={
        <>
          <div className="year-chips" role="radiogroup" aria-label="Eenheid">
            {(['kwh', 'eur'] as const).map((u) => (
              <button key={u} type="button" role="radio" aria-checked={unit === u} className={unit === u ? 'active' : ''} onClick={() => setUnit(u)}>
                {u === 'kwh' ? 'kWh' : 'Euro'}
              </button>
            ))}
          </div>
          <div className="year-chips" role="radiogroup" aria-label="Periode">
            {([14, 30, 90] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={span === s} className={span === s ? 'active' : ''} onClick={() => setSpan(s)}>
                {s} dagen
              </button>
            ))}
          </div>
        </>
      }
      table={
        <table>
          <thead>
            <tr>
              <th>Dag</th>
              {m.rooms.map((r) => <th key={r.id}>{r.naam}</th>)}
              <th>Samen</th>
              <th>Kosten</th>
            </tr>
          </thead>
          <tbody>
            {[...shown].reverse().map((d) => (
              <tr key={d.key}>
                <td>{date(d)}{d.running ? ' (loopt nog)' : ''}</td>
                {m.rooms.map((r, i) => <td key={r.id}>{d.kwh ? fmt.kwh(d.kwh[i]) : '–'}</td>)}
                <td>{d.kwh ? fmt.kwh(sumOf(d.kwh)) : 'geen dagtotaal'}</td>
                <td>{d.eur ? fmt.eur2(sumOf(d.eur)) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="stat-grid heat-day-stats">
        {stats.map((s) => (
          <div key={s.k} className="stat">
            <span className="k">{s.k}</span>
            <strong>{s.v}</strong>
            <span className="hint">{s.sub}</span>
          </div>
        ))}
      </div>
      <StackedColumns
        ariaLabel={`Gestapelde kolommen: verbruik van de radiatoren per dag, per radiator, in ${unit === 'kwh' ? 'kWh' : 'euro'}`}
        categories={shown.map((d) => dayName(d.key, { day: 'numeric', month: 'short' }))}
        categoryTitles={shown.map((d) => `${longDate(d.key)}${d.running ? ', tot nu toe' : d.kwh === null ? ': geen dagtotaal' : ''}`)}
        up={m.rooms.map((r) => ({ key: r.id, label: r.naam, color: r.color }))}
        down={[]}
        values={Object.fromEntries(m.rooms.map((r, i) => [r.id, shown.map((d) => pick(d)?.[i] ?? MISSING)]))}
        format={(v) => (v < 0 ? '–' : show(v))}
        extraRows={(i) => {
          const d = shown[i];
          return d.kwh === null
            ? []
            : [
                { label: 'samen', value: fmt.kwh(sumOf(d.kwh)), strong: true },
                { label: 'kosten', value: d.eur === null ? 'onbekend' : fmt.eur2(sumOf(d.eur)) },
              ];
        }}
        unit={unit === 'kwh' ? 'kWh' : '€'}
        tickEvery={span === 14 ? 3 : span === 30 ? 5 : 15}
        height={240}
      />
      <p className="hint">
        {hasFixed && `Kosten${hasDyn ? ' tot je dynamische contract' : ''}: ${fmt.perKwh(prices.vast)} per kWh, het gemiddelde van je normaal- en daltarief met belasting. `}
        {hasDyn && 'Vanaf je dynamische contract: de beursprijs per uur met opslag en belasting, gewogen naar wanneer de radiatoren aanstonden. Is dat voor een dag niet bekend, dan de gemiddelde prijs van die dag. '}
        {!hasDyn && prices.dynVanaf && `Vanaf ${dayName(prices.dynVanaf, { day: 'numeric', month: 'long' })} rekent deze kaart met de dynamische uurprijzen. `}
        Eigen zonnestroom is er niet van afgetrokken.
        {missing > 0 && ` Van ${missing} ${missing === 1 ? 'dag' : 'dagen'} is geen dagtotaal bewaard: die plekken zijn leeg en tellen niet mee.`}
      </p>
    </Card>
  );
}

/* ---------- een dag onder de loep ---------- */

interface Slot {
  /** eerste kwartier (index) en aantal kwartieren */
  i: number;
  len: number;
  /** vermogen per ruimte (kW), null = niet bekend */
  kw: Array<number | null>;
  /** het deel van het vermogen per ruimte (kW) dat een schatting is, bovenop kw; null = geen schatting */
  ekw: Array<number | null>;
  /** 'm' alles gemeten, 'g' deels afgeleid of deels onbekend, 'e' alleen schatting, '-' niets bekend */
  st: 'm' | 'g' | 'e' | '-';
}

/** Gestreepte vulling in de kleur van een ruimte: zo zie je wat geschat is en niet gemeten. */
function EstPatterns({ rooms }: { rooms: Array<{ id: string; color: string }> }) {
  return (
    <>
      {rooms.map((r) => (
        <pattern key={r.id} id={`heat-est-${r.id}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill={r.color} opacity="0.16" />
          <line x1="0" y1="0" x2="0" y2="5" stroke={r.color} strokeWidth="2" opacity="0.85" />
        </pattern>
      ))}
    </>
  );
}

function DayCard({ m, adaxTotals }: { m: Model; adaxTotals: Map<string, { start: number; wh: number }> }) {
  const days = useMemo(() => m.days.filter((d) => d.known > 0 || d.estQ > 0), [m]);
  const [picked, setPicked] = useState<string | null>(null);
  const [mode, setMode] = useState<'minuut' | 'kwartier' | 'uur'>('kwartier');
  const [hover, setHover] = useState<number | null>(null);
  const sel = days.find((d) => d.key === picked) ?? days[days.length - 1];

  const slots = useMemo<Slot[]>(() => {
    if (!sel) return [];
    const step = mode === 'uur' ? 4 : 1;
    const out: Slot[] = [];
    for (let i = sel.a; i < sel.b; ) {
      // een uur loopt tot het volgende hele uur, ook op dagen waarop de klok verspringt
      let len = 1;
      if (step === 4) while (i + len < sel.b && !m.firstOfHour[i + len]) len++;
      const kwr: Array<number | null> = [];
      const ekw: Array<number | null> = [];
      let worst: 'm' | 'g' = 'm';
      let anyM = false;
      let anyE = false;
      for (const r of m.rooms) {
        let sum = 0;
        let k = 0;
        let esum = 0;
        let ke = 0;
        for (let j = i; j < i + len; j++) {
          if (r.wh[j] !== null) {
            sum += r.wh[j] as number;
            k++;
            if (r.st[j] !== 'm' && worst === 'm') worst = 'g';
          } else if (r.est[j] !== null) {
            esum += r.est[j] as number;
            ke++;
          }
        }
        if (k + ke < len && worst === 'm') worst = 'g';
        if (k > 0) anyM = true;
        if (ke > 0) anyE = true;
        // gemeten en geschat delen dezelfde noemer, zodat de twee stukken samen het gemiddelde vermogen van het blok zijn
        const span = (k + ke) * 0.25;
        kwr.push(k > 0 ? kw(sum, span) : null);
        ekw.push(ke > 0 ? kw(esum, span) : null);
      }
      out.push({ i, len, kw: kwr, ekw, st: anyM ? worst : anyE ? 'e' : '-' });
      i += len;
    }
    return out;
  }, [m, sel, mode]);

  if (!sel) return null;
  const nQ = sel.b - sel.a;
  const W = 760;
  const H = 230;
  const PAD = { l: 52, r: 10, t: 14, b: 26 };
  const plotW = W - PAD.l - PAD.r;
  const x = (qi: number) => PAD.l + (qi / nQ) * plotW;
  const sums = slots.map((s) => s.kw.reduce<number>((t, v, ri) => t + (v ?? 0) + (s.ekw[ri] ?? 0), 0));
  const peak = Math.max(...sums, 0.1);
  const ticks = niceTicks(0, peak, 3);
  const top = ticks[ticks.length - 1];
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  const hourLabels = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => ({ h, qi: m.hourStart(sel, h) - sel.a })).filter((l) => l.qi >= 0);

  // kamertemperatuur en ingestelde temperatuur
  const hasTemp = m.rooms.some((r) => {
    for (let i = sel.a; i < sel.b; i++) if (r.temp[i] !== null) return true;
    return false;
  });
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const r of m.rooms) {
    for (let i = sel.a; i < sel.b; i++) {
      for (const v of [r.temp[i], r.doel[i]]) {
        if (v !== null) {
          tMin = Math.min(tMin, v);
          tMax = Math.max(tMax, v);
        }
      }
    }
  }
  const TH = 140;
  const tTicks = hasTemp ? niceTicks(Math.floor(tMin - 0.5), Math.ceil(tMax + 0.5), 3) : [];
  const tLo = tTicks[0] ?? 0;
  const tHi = tTicks[tTicks.length - 1] ?? 1;
  const ty = (v: number) => PAD.t + (1 - (v - tLo) / (tHi - tLo)) * (TH - PAD.t - PAD.b);
  const path = (series: Array<number | null>, steps: boolean) => {
    let d = '';
    let prevQ = -9;
    for (let i = sel.a; i < sel.b; i++) {
      const v = series[i];
      if (v === null) continue;
      const qi = i - sel.a + 0.5;
      const gap = qi - prevQ > 3.5;
      if (gap || !d) d += `M${x(qi).toFixed(1)},${ty(v).toFixed(1)}`;
      else if (steps) d += `H${x(qi).toFixed(1)}V${ty(v).toFixed(1)}`;
      else d += `L${x(qi).toFixed(1)},${ty(v).toFixed(1)}`;
      prevQ = qi;
    }
    return d;
  };

  // Adax-dagtotaal naast wat wij per kwartier hebben
  const adaxDay = adaxTotals.get(sel.key);
  const ours = adaxDay ? ourWindow(m, adaxDay.start) : null;

  const dayMax = Math.max(...days.map((d) => d.kwh + d.est), 1);
  const estKinds = new Set<string>();
  for (const r of m.rooms) for (let i = sel.a; i < sel.b; i++) if (r.es[i] && r.es[i] !== '-') estKinds.add(r.es[i]);
  const hs = hover !== null ? slots[hover] : null;
  const peakIdx = sums.indexOf(Math.max(...sums));
  const cover = sel.expected ? Math.round((sel.known / sel.expected) * 100) : 0;

  return (
    <Card
      title="Een dag onder de loep"
      subtitle="Het gemiddelde vermogen per minuut, kwartier of uur, met de kamertemperatuur eronder. Kies hieronder een dag."
      actions={
        <div className="year-chips" role="radiogroup" aria-label="Detailniveau">
          {(['minuut', 'kwartier', 'uur'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={mode === k} className={mode === k ? 'active' : ''} onClick={() => setMode(k)}>
              {k === 'minuut' ? 'Per minuut' : k === 'kwartier' ? 'Per kwartier' : 'Per uur'}
            </button>
          ))}
        </div>
      }
    >
      {mode === 'minuut' ? (
        <MinuteChart
          dayKey={sel.key}
          live={sel.b > m.nowIdx}
          rooms={m.rooms}
          hourMarks={hourLabels.map((l) => ({ h: l.h, min: l.qi * 15 }))}
          dims={{ W, H, PAD }}
        />
      ) : (
        <>
      <div className="solar-readout" aria-live="polite">
        {hs ? (
          <>
            <strong>{clock(m.from + hs.i * Q)}</strong>
            {mode === 'uur' ? ` – ${clock(m.from + (hs.i + hs.len) * Q)}` : ''} ·{' '}
            {hs.st === '-'
              ? 'geen meting'
              : m.rooms
                  .map((r, ri) => {
                    const total = hs.kw[ri] === null && hs.ekw[ri] === null ? null : (hs.kw[ri] ?? 0) + (hs.ekw[ri] ?? 0);
                    const guess = hs.ekw[ri] ?? 0;
                    return `${r.naam} ${total === null ? '–' : fmtKw(total)}${guess > 0 && hs.st !== 'e' ? ` (waarvan ${fmtKw(guess)} geschat)` : ''}`;
                  })
                  .join(' · ')}
            {hs.st === 'e' && ' · geschat, niet gemeten'}
            {hs.st === 'g' && ' · deels afgeleid of onvolledig'}
          </>
        ) : (
          <>
            <strong>{fmt.kwh(sel.kwh)}</strong> per {mode === 'uur' ? 'uur' : 'kwartier'} gemeten{sel.est > 0 ? `, plus ${fmt.kwh(sel.est)} geschat` : ''} · {longDate(sel.key)} · piek {fmtKw(sums[peakIdx] ?? 0)} om {clock(m.from + (slots[peakIdx]?.i ?? 0) * Q)}
          </>
        )}
      </div>
      <svg className="heat-day" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Vermogen per ${mode} van de radiatoren op ${longDate(sel.key)}`} onMouseLeave={() => setHover(null)}>
        <defs>
          <pattern id="heat-gap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--text-muted)" strokeWidth="1.2" strokeOpacity="0.45" />
          </pattern>
          <EstPatterns rooms={m.rooms} />
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {t === top ? `${fmt.one(t)} kW` : fmt.one(t)}
            </text>
          </g>
        ))}
        {hourLabels.map((l) => (
          <text key={l.h} x={x(l.qi)} y={H - 8} textAnchor="middle" className="solar-axis">
            {l.h}u
          </text>
        ))}
        {slots.map((s, si) => {
          const x0 = x(s.i - sel.a) + 0.5;
          const w = Math.max(1, x(s.i - sel.a + s.len) - x(s.i - sel.a) - 1);
          const future = s.i >= m.nowIdx;
          if (s.st === '-') {
            return future ? null : <rect key={si} x={x0} y={PAD.t} width={w} height={H - PAD.t - PAD.b} fill="url(#heat-gap)" opacity="0.55" />;
          }
          // per ruimte eerst het gemeten deel, daarbovenop het geschatte deel (gestreept)
          let acc = 0;
          const measured: React.ReactNode[] = [];
          const guessed: React.ReactNode[] = [];
          m.rooms.forEach((r, ri) => {
            for (const [kind, v] of [
              ['m', s.kw[ri]],
              ['e', s.ekw[ri]],
            ] as const) {
              if (v === null || v <= 0) continue;
              const y1 = y(acc + v);
              const y0 = y(acc);
              acc += v;
              const rect = (
                <rect
                  key={`${r.id}${kind}`}
                  x={x0}
                  y={y1}
                  width={w}
                  height={Math.max(0.5, y0 - y1)}
                  fill={kind === 'm' ? r.color : `url(#heat-est-${r.id})`}
                  rx={Math.min(2, w / 3)}
                />
              );
              (kind === 'm' ? measured : guessed).push(rect);
            }
          });
          return (
            <g key={si}>
              <g opacity={s.st === 'g' ? 0.6 : 1}>{measured}</g>
              <g>{guessed}</g>
            </g>
          );
        })}
        {hover !== null && hs && <rect x={x(hs.i - sel.a)} y={PAD.t} width={x(hs.i - sel.a + hs.len) - x(hs.i - sel.a)} height={H - PAD.t - PAD.b} className="heat-cursor" />}
        {slots.map((s, si) => (
          <rect key={`h${si}`} x={x(s.i - sel.a)} y={PAD.t} width={x(s.i - sel.a + s.len) - x(s.i - sel.a)} height={H - PAD.t - PAD.b} fill="transparent" onMouseEnter={() => setHover(si)} />
        ))}
      </svg>
      <div className="heat-legend" aria-hidden="true">
        {m.rooms.map((r) => (
          <span key={r.id}>
            <i style={{ background: r.color }} />
            {r.naam}
          </span>
        ))}
        <span>
          <i className="heat-legend-est" />
          afgeleid uit metingen eerder en later in dat uur
        </span>
        <span>
          <i className="heat-legend-estim" />
          geschat voor kwartieren zonder meting
        </span>
        <span>
          <i className="heat-legend-gap" />
          niet gemeten
        </span>
      </div>
        </>
      )}

      {hasTemp ? (
        <>
          <h3 className="mini-title">Kamertemperatuur (lijn) en ingestelde temperatuur (stippellijn)</h3>
          <svg className="heat-day" viewBox={`0 0 ${W} ${TH}`} role="img" aria-label={`Kamertemperatuur en ingestelde temperatuur op ${longDate(sel.key)}`}>
            {tTicks.map((t) => (
              <g key={t}>
                <line x1={PAD.l} x2={W - PAD.r} y1={ty(t)} y2={ty(t)} className="solar-grid" />
                <text x={PAD.l - 8} y={ty(t) + 4} textAnchor="end" className="solar-axis">
                  {t === tHi ? `${t} °C` : t}
                </text>
              </g>
            ))}
            {hourLabels.map((l) => (
              <text key={l.h} x={x(l.qi)} y={TH - 8} textAnchor="middle" className="solar-axis">
                {l.h}u
              </text>
            ))}
            {m.rooms.map((r) => (
              <g key={r.id}>
                <path d={path(r.doel, true)} fill="none" stroke={r.color} strokeWidth="1.5" strokeDasharray="4 4" opacity="0.7" />
                <path d={path(r.temp, false)} fill="none" stroke={r.color} strokeWidth="2.2" strokeLinejoin="round" />
                {/* een losse meting heeft geen lijn, dus ook een punt per meting */}
                {Array.from({ length: sel.b - sel.a }, (_, k) => {
                  const v = r.temp[sel.a + k];
                  return v === null ? null : <circle key={k} cx={x(k + 0.5)} cy={ty(v)} r={2.4} fill={r.color} />;
                })}
              </g>
            ))}
          </svg>
        </>
      ) : (
        <p className="hint">
          Van deze dag zijn geen kamertemperaturen bewaard. Het dashboard bewaart ze sinds de laatste aanpassing bij elke meting; vanaf dan vult deze grafiek zich.
        </p>
      )}

      <p className="hint heat-reconcile">
        Van deze dag zijn {sel.known} van de {sel.expected} kwartieren bekend ({cover}%).
        {adaxDay && ours ? (
          <>
            {' '}
            Adax meldt voor 04:00 tot 04:00 samen <strong>{fmt.kwh(adaxDay.wh / 1000)}</strong>; onze kwartieren dekken daarvan <strong>{fmt.kwh(ours.wh / 1000)}</strong> (
            {adaxDay.wh > 0 ? Math.round((ours.wh / adaxDay.wh) * 100) : 100}%). Het verschil valt in kwartieren die we niet gemeten hebben.
            {ours.est > 0 && (
              <>
                {' '}
                Gemeten plus geschat komt op <strong>{fmt.kwh((ours.measured + ours.est) / 1000)}</strong>.
              </>
            )}
          </>
        ) : (
          ' Het dagtotaal van Adax is voor deze dag nog niet beschikbaar of niet meer op te halen (Adax geeft alleen de laatste zeven dagen).'
        )}
        {sel.estQ > 0 && (
          <>
            {' '}
            Voor {sel.estQ} kwartieren is een <strong>schatting</strong> toegevoegd ({fmt.kwh(sel.est)}), gestreept en los van de metingen.{' '}
            {estKinds.has('d') && 'Die verdeelt wat Adax voor de dag meer meldt dan we gemeten hebben over de ontbrekende kwartieren, volgens het gebruikelijke dagverloop van die radiator. '}
            {estKinds.has('p') && 'Waar Adax geen dagtotaal geeft, volgt de schatting het gebruikelijke dagverloop op het niveau van de gemeten kwartieren van die dag. '}
            Het is een inschatting van wat logisch zou zijn, geen meting.
          </>
        )}
      </p>

      <div className="day-strip" role="radiogroup" aria-label="Kies een dag">
        {days.map((d, idx) => {
          const [, mo, da] = d.key.split('-').map(Number);
          const thin = d.expected > 0 && d.known / d.expected < 0.5;
          return (
            <button
              key={d.key}
              type="button"
              role="radio"
              aria-checked={d.key === sel.key}
              className={`${d.key === sel.key ? 'active' : ''} ${thin ? 'thin' : ''}`}
              title={`${dayName(d.key, { weekday: 'short', day: 'numeric', month: 'short' })}: ${fmt.kwh(d.kwh)} gemeten${d.est > 0 ? `, plus ${fmt.kwh(d.est)} geschat` : ''}, ${d.known} van ${d.expected} kwartieren`}
              onClick={() => setPicked(d.key)}
            >
              <i
                className={d.est > 0 ? 'with-est' : undefined}
                style={{ height: `${Math.max(4, ((d.kwh + d.est) / dayMax) * 100)}%`, ['--m' as string]: `${d.kwh + d.est > 0 ? (d.kwh / (d.kwh + d.est)) * 100 : 100}%` }}
              />
              <span>
                {da}
                {(da === 1 || idx === 0) && <em>{MONTHS[mo - 1]}</em>}
              </span>
            </button>
          );
        })}
      </div>
      <p className="hint">
        Een lichte kolom is een dag waarvan we minder dan de helft van de kwartieren hebben: het echte verbruik was daar hoger. Het gestreepte stuk bovenop een kolom is geschat.
      </p>
    </Card>
  );
}

/* ---------- minuutverloop: Adax-teller voor de hoeveelheid, P1 voor het moment ---------- */

interface MinuteDims {
  W: number;
  H: number;
  PAD: { l: number; r: number; t: number; b: number };
}

const SRC_OPACITY: Record<string, number> = { f: 1, a: 0.55, p: 0.35 };

function MinuteChart({ dayKey, live, rooms, hourMarks, dims }: { dayKey: string; live: boolean; rooms: RoomData[]; hourMarks: Array<{ h: number; min: number }>; dims: MinuteDims }) {
  const fetchMin = useCallback(() => api.adaxMinutes(dayKey), [dayKey]);
  const { data, error } = usePoll<AdaxMinutesData>(fetchMin, live ? 60_000 : 10 * 60_000);
  const now = useNow(60_000);
  const [hover, setHover] = useState<number | null>(null);
  const { W, H, PAD } = dims;
  const plotW = W - PAD.l - PAD.r;

  const model = useMemo(() => {
    if (!data || data.d !== dayKey) return null;
    const colorOf = new Map(rooms.map((r) => [r.id, r.color]));
    const sums = new Array<number>(data.n).fill(0);
    let wh = 0;
    let whP1 = 0;
    let whE = 0;
    for (const r of data.rooms) {
      for (let i = 0; i < data.n; i++) {
        const v = r.w[i];
        if (v !== null && v !== undefined) {
          sums[i] += v;
          if (r.src[i] === 'p') whP1 += v / 60;
          else if (r.src[i] === 'e') whE += v / 60;
          else wh += v / 60;
        }
      }
    }
    return { data, colorOf, sums, wh, whP1, whE };
  }, [data, dayKey, rooms]);

  if (!model) return <p className="hint">{error ?? 'Minuutverloop ophalen…'}</p>;
  const { data: d, colorOf, sums, wh, whP1, whE } = model;
  const n = d.n;
  const nowMin = (now - d.from) / 60_000;
  const peakW = Math.max(...sums, 100);
  const ticks = niceTicks(0, peakW / 1000, 3);
  const top = ticks[ticks.length - 1];
  const x = (min: number) => PAD.l + (min / n) * plotW;
  const y = (kwv: number) => PAD.t + (1 - kwv / top) * (H - PAD.t - PAD.b);
  const bw = Math.max(0.4, plotW / n);

  // per kamer en per soort meting één pad: een rechthoek per minuut, gestapeld
  const paths = new Map<string, string>();
  const acc = new Array<number>(n).fill(0);
  for (const r of d.rooms) {
    for (let i = 0; i < n; i++) {
      const v = r.w[i];
      if (v === null || v === undefined || v <= 0) continue;
      const lo = acc[i];
      acc[i] += v / 1000;
      const key = `${r.id}|${r.src[i]}`;
      const y1 = y(acc[i]);
      const hh = Math.max(0.5, y(lo) - y1);
      paths.set(key, `${paths.get(key) ?? ''}M${x(i).toFixed(2)},${y1.toFixed(2)}h${bw.toFixed(2)}v${hh.toFixed(2)}h${(-bw).toFixed(2)}z`);
    }
  }
  // minuten waarvan we niets weten (en die voorbij zijn)
  const unknown = (i: number) => i < nowMin && d.rooms.every((r) => r.src[i] === '-');
  const gaps: Array<[number, number]> = [];
  for (let i = 0; i < n; ) {
    if (unknown(i)) {
      let j = i;
      while (j < n && unknown(j)) j++;
      gaps.push([i, j]);
      i = j;
    } else i++;
  }

  const hi = hover !== null ? Math.max(0, Math.min(n - 1, hover)) : null;
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setHover(Math.floor(((px - PAD.l) / plotW) * n));
  };
  const clockAt = (min: number) => clock(d.from + min * 60_000);
  let peakI = 0;
  sums.forEach((v, i) => {
    if (v > sums[peakI]) peakI = i;
  });

  return (
    <>
      <div className="solar-readout" aria-live="polite">
        {hi !== null ? (
          <>
            <strong>{clockAt(hi)}</strong> ·{' '}
            {d.rooms.map((r) => `${r.naam} ${r.w[hi] === null || r.w[hi] === undefined ? '–' : `${Math.round(r.w[hi] as number)} W`}`).join(' · ')}
            {d.rooms.some((r) => r.src[hi] === 'e') && ' · geschat, niet gemeten'}
            {d.rooms.some((r) => r.src[hi] === 'a') && ' · deels gelijkmatig verdeeld'}
          </>
        ) : (
          <>
            <strong>{fmt.kwh(wh / 1000)}</strong> volgens Adax{whE > 0 ? `, plus ${fmt.kwh(whE / 1000)} geschat voor kwartieren zonder meting` : ''}
            {whP1 > 0 ? `, plus ${fmt.kwh(whP1 / 1000)} alleen uit P1 geschat` : ''} · piek {fmtKw(sums[peakI] / 1000)} om {clockAt(peakI)}
          </>
        )}
      </div>
      <svg className="heat-day" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Vermogen per minuut van de radiatoren op ${longDate(dayKey)}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <defs>
          <pattern id="heat-gap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--text-muted)" strokeWidth="1.2" strokeOpacity="0.45" />
          </pattern>
          <EstPatterns rooms={rooms} />
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {t === top ? `${fmt.one(t)} kW` : fmt.one(t)}
            </text>
          </g>
        ))}
        {hourMarks.map((l) => (
          <text key={l.h} x={x(l.min)} y={H - 8} textAnchor="middle" className="solar-axis">
            {l.h}u
          </text>
        ))}
        {gaps.map(([a, b]) => (
          <rect key={a} x={x(a)} y={PAD.t} width={Math.max(1, x(b) - x(a))} height={H - PAD.t - PAD.b} fill="url(#heat-gap)" opacity="0.55" />
        ))}
        {[...paths].map(([key, dd]) => {
          const [rid, src] = key.split('|');
          return <path key={key} d={dd} fill={src === 'e' ? `url(#heat-est-${rid})` : (colorOf.get(rid) ?? 'var(--series-1)')} opacity={SRC_OPACITY[src] ?? 1} />;
        })}
        {hi !== null && <rect x={x(hi)} y={PAD.t} width={Math.max(1.5, bw)} height={H - PAD.t - PAD.b} className="heat-cursor" />}
      </svg>
      <div className="heat-legend" aria-hidden="true">
        {rooms.map((r) => (
          <span key={r.id}>
            <i style={{ background: r.color }} />
            {r.naam}
          </span>
        ))}
        <span>
          <i className="heat-legend-est" />
          vervaagd: gelijkmatig over het kwartier verdeeld of alleen uit P1 geschat
        </span>
        <span>
          <i className="heat-legend-estim" />
          gestreept: geschat voor kwartieren zonder meting
        </span>
        <span>
          <i className="heat-legend-gap" />
          niet gemeten
        </span>
      </div>
      <p className="hint">
        Zo is dit opgebouwd: de Adax-teller bepaalt hoeveel energie een radiator in elk kwartier gebruikte, en de P1-meter laat zien in welke minuten die energie werd afgenomen. Elk kwartier klopt dus met
        Adax; het moment komt van P1.{' '}
        {d.rooms
          .map((r) =>
            r.timing
              ? `${r.naam}: moment van P1, fase L${r.fase} (correlatie ${(r.r ?? 0).toFixed(2).replace('.', ',')}).`
              : `${r.naam}: gelijkmatig verdeeld${r.fase !== null && r.r !== null ? `, want fase L${r.fase} past er te weinig bij (correlatie ${r.r.toFixed(2).replace('.', ',')})` : ', want P1 heeft er te weinig minuten van'}.`,
          )
          .join(' ')}{' '}
        Een radiator deelt zijn fase met andere apparaten, dus een puls kan soms een minuut verschuiven.
      </p>
    </>
  );
}

/* ---------- wanneer staat de verwarming aan ---------- */

/** Is meer dan een kwart van dit dagdeel geschat? Een enkel gemist kwartier hoeft niet op te vallen. */
const mostlyEst = (c: { kwh: number; est: number }) => c.est > 0.25 * c.kwh && c.est >= 0.05;

/** De laatste zeven dagen in vier dagdelen, met het verbruik als getal. Het verloop per uur staat in "Een dag onder de loep". */
function PatternCard({ m }: { m: Model }) {
  const [roomId, setRoomId] = useState<string>('alle');
  const view = useMemo(() => {
    const rooms = roomId === 'alle' ? m.rooms : m.rooms.filter((r) => r.id === roomId);
    const lastDay = m.dayKey[Math.min(m.n - 1, Math.max(0, m.nowIdx))];
    const rows = m.days
      .slice(-7)
      .reverse()
      .map((d) => {
        const cells = BLOCKS.map(() => ({ kwh: 0, known: 0, est: 0, running: false }));
        for (let i = d.a; i < d.b; i++) {
          const c = cells[Math.floor(m.hour[i] / 6)];
          if (i === m.nowIdx) c.running = true;
          for (const r of rooms) {
            const v = r.wh[i] ?? r.est[i];
            if (v === null) continue;
            c.kwh += v / 1000;
            c.known++;
            if (r.wh[i] === null) c.est += v / 1000;
          }
        }
        return { key: d.key, today: d.key === lastDay, cells };
      });
    const max = Math.max(0.1, ...rows.flatMap((r) => r.cells.map((c) => c.kwh)));
    // de samenvatting telt alleen afgelopen dagen waarvan elk dagdeel bekend is
    const full = rows.filter((r) => !r.today && r.cells.every((c) => c.known > 0));
    const per = BLOCKS.map((b, i) => ({ label: b.label.toLowerCase(), kwh: full.reduce((t, r) => t + r.cells[i].kwh, 0) }));
    const total = per.reduce((t, x) => t + x.kwh, 0);
    const sorted = [...per].sort((x, y) => y.kwh - x.kwh);
    return { rows, max, days: full.length, total, top: sorted[0], low: sorted[sorted.length - 1], anyEst: rows.some((r) => r.cells.some(mostlyEst)) };
  }, [m, roomId]);

  const share = (kwh: number) => fmt.pct(kwh / view.total);
  const yesterday = view.rows[0]?.today ? view.rows[1]?.key : undefined;
  return (
    <Card
      title="Wanneer staat de verwarming aan?"
      subtitle="Verbruik per dagdeel in kWh, de laatste 7 dagen. Hoe feller de kleur, hoe meer verbruik."
      actions={
        <div className="year-chips" role="radiogroup" aria-label="Ruimte">
          {[{ id: 'alle', naam: 'Alle ruimtes' }, ...m.rooms].map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={roomId === r.id} className={roomId === r.id ? 'active' : ''} onClick={() => setRoomId(r.id)}>
              {r.naam}
            </button>
          ))}
        </div>
      }
    >
      {view.days > 1 && view.total > 0 && (
        <p className="heat-parts-lead">
          Het meeste verbruik valt in de <strong>{view.top.label}</strong> ({share(view.top.kwh)}), het minste in de <strong>{view.low.label}</strong> ({share(view.low.kwh)}).
        </p>
      )}
      <table className="heat-parts">
        <thead>
          <tr>
            <th scope="col" aria-label="Dag" />
            {BLOCKS.map((b) => (
              <th key={b.label} scope="col">
                {b.label}
                <small>{b.from} – {b.to} u</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.today ? 'Vandaag' : r.key === yesterday ? 'Gisteren' : dayName(r.key, { weekday: 'short', day: 'numeric', month: 'short' })}</th>
              {r.cells.map((c, i) => (
                <td key={BLOCKS[i].label}>
                  <span className={c.known ? 'heat-part' : 'heat-part is-empty'} style={c.known ? { background: partColor(c.kwh / view.max) } : undefined}>
                    {c.known ? `${mostlyEst(c) ? '≈ ' : ''}${fmt.one(c.kwh)}` : '–'}
                    {c.running && c.known > 0 && <small>tot nu</small>}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        {view.anyEst && 'Bij ≈ is meer dan een kwart geschat, omdat er toen niet gemeten is. '}
        Het verloop per uur zie je bij &lsquo;Een dag onder de loep&rsquo;.
      </p>
    </Card>
  );
}

/* ---------- gemiddelde dag ---------- */

const BLOCKS = [
  { label: 'Nacht', sub: '00 tot 06 uur', from: 0, to: 6 },
  { label: 'Ochtend', sub: '06 tot 12 uur', from: 6, to: 12 },
  { label: 'Middag', sub: '12 tot 18 uur', from: 12, to: 18 },
  { label: 'Avond', sub: '18 tot 24 uur', from: 18, to: 24 },
];

function AverageDayCard({ m }: { m: Model }) {
  const [span, setSpan] = useState<7 | 14 | 0>(14);
  const days = useMemo(() => {
    const ok = m.days.filter((d) => d.known >= 24);
    return span ? ok.slice(-span) : ok;
  }, [m, span]);

  const stats = useMemo(() => {
    // gemiddeld vermogen per uur van de dag en per ruimte: alleen kwartieren die we kennen
    const acc = m.rooms.map(() => Array.from({ length: 24 }, () => ({ wh: 0, k: 0 })));
    for (const d of days) {
      for (let i = d.a; i < d.b; i++) {
        m.rooms.forEach((r, ri) => {
          if (r.wh[i] === null) return;
          acc[ri][m.hour[i]].wh += r.wh[i] as number;
          acc[ri][m.hour[i]].k++;
        });
      }
    }
    const perHour = acc.map((rows) => rows.map((c) => (c.k ? kw(c.wh, c.k * 0.25) : 0)));
    const blocks = BLOCKS.map((b) => {
      let kwh = 0;
      for (let h = b.from; h < b.to; h++) for (const rows of perHour) kwh += rows[h];
      return { ...b, kwh };
    });
    const total = blocks.reduce((s, b) => s + b.kwh, 0);
    return { perHour, blocks, total };
  }, [m, days]);

  if (!days.length) return null;
  return (
    <Card
      title="Een gemiddelde dag"
      subtitle="Het gemiddelde vermogen per uur van de dag, over de dagen waarvan we minstens de helft hebben."
      actions={
        <div className="year-chips" role="radiogroup" aria-label="Periode">
          {([7, 14, 0] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={span === s} className={span === s ? 'active' : ''} onClick={() => setSpan(s)}>
              {s ? `Laatste ${s} dagen` : 'Alles'}
            </button>
          ))}
        </div>
      }
    >
      <StackedColumns
        ariaLabel="Gestapelde kolommen: gemiddeld vermogen per uur van de dag, per radiator, in kW"
        categories={Array.from({ length: 24 }, (_, h) => String(h))}
        categoryTitles={Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00 tot ${String((h + 1) % 24).padStart(2, '0')}:00`)}
        up={m.rooms.map((r) => ({ key: r.id, label: r.naam, color: r.color }))}
        down={[]}
        values={Object.fromEntries(m.rooms.map((r, ri) => [r.id, stats.perHour[ri]]))}
        height={200}
        tickEvery={3}
        unit="kW"
        format={(v) => fmtKw(v)}
        extraRows={(h) => [{ label: 'Samen', value: fmtKw(stats.perHour.reduce((s, rows) => s + rows[h], 0)), strong: true }]}
      />
      <div className="heat-blocks">
        {stats.blocks.map((b) => (
          <div key={b.label} className="heat-block">
            <span className="heat-block-label">{b.label}</span>
            <strong>{fmt.kwh(b.kwh)}</strong>
            <span className="heat-block-sub">
              {b.sub} · {stats.total ? Math.round((b.kwh / stats.total) * 100) : 0}%
            </span>
            <i style={{ width: `${stats.total ? (b.kwh / stats.total) * 100 : 0}%` }} />
          </div>
        ))}
      </div>
      <p className="hint">
        Gemiddeld {fmt.kwh(stats.total)} per dag, over {days.length} dagen. Dit zijn alleen de gemeten kwartieren; kwartieren zonder meting en schattingen tellen niet mee, dus het echte
        dagverbruik ligt iets hoger. Het goede dagtotaal staat in de kaart bovenaan.
      </p>
    </Card>
  );
}

/* ---------- hoe goed meten we dit ---------- */

function CoverageCard({ m, adaxTotals, lastSample, now }: { m: Model; adaxTotals: Map<string, { start: number; wh: number }>; lastSample: number | null; now: number }) {
  const rows = [...adaxTotals.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 8)
    .map(([key, v]) => {
      const ours = ourWindow(m, v.start);
      return { key, adax: v.wh / 1000, ours: ours.wh / 1000, pct: v.wh > 0 ? Math.min(100, Math.round((ours.wh / v.wh) * 100)) : 100, known: ours.known, total: ours.total };
    });
  const age = lastSample ? (now - lastSample) / 60_000 : null;
  const stale = age !== null && age > 40;
  const recentDays = m.days.slice(-7);
  const exp = recentDays.reduce((s, d) => s + d.expected, 0);
  const known = recentDays.reduce((s, d) => s + d.known, 0);
  const measured = recentDays.reduce((s, d) => s + d.measured, 0);
  return (
    <Card title="Hoe goed meten we dit?" subtitle="Adax geeft zelf alleen dagtotalen van de laatste zeven dagen. Alles per kwartier komt uit onze eigen metingen, dus hier staat wat we missen.">
      <div className="heat-cover-stats">
        <div>
          <strong>{exp ? Math.round((known / exp) * 100) : 0}%</strong>
          <span>van de kwartieren in de laatste 7 dagen bekend</span>
        </div>
        <div>
          <strong>{exp ? Math.round((measured / exp) * 100) : 0}%</strong>
          <span>daarvan direct gemeten, de rest is afgeleid</span>
        </div>
        <div className={stale ? 'warn' : ''}>
          <strong>{age === null ? '–' : age < 2 ? 'zojuist' : age < 90 ? `${Math.round(age)} min` : clock(lastSample ?? now)}</strong>
          <span>{stale ? 'sinds de laatste meting: de collector draait niet' : 'sinds de laatste meting'}</span>
        </div>
      </div>
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="heat-table">
            <thead>
              <tr>
                <th>Dag (04:00 tot 04:00)</th>
                <th>Dagtotaal Adax</th>
                <th>Onze kwartieren</th>
                <th>Gedekt</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{dayName(r.key, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                  <td>{fmt.kwh(r.adax)}</td>
                  <td>{fmt.kwh(r.ours)}</td>
                  <td>
                    <span className="heat-bar" aria-hidden="true">
                      <i style={{ width: `${r.pct}%` }} />
                    </span>
                    {r.pct}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">
        De radiatoren melden hun verbruik binnen het lopende klokuur; elk uur begint weer bij nul. Het dashboard leest ze daarom elke minuut
        uit en bewaart elke meting, dus een kwartier is volledig als het dashboard of <code>npm run collect</code> toen draaide. Stond de laptop in slaapstand, dan blijft
        het dagtotaal van Adax (de laatste zeven dagen, dus start het dashboard minstens één keer per week) wel kloppen, maar zijn die kwartieren leeg. Voor een sluitende
        reeks is een apparaat nodig dat altijd aan staat, zoals de Pi-collector.
      </p>
    </Card>
  );
}

/* ---------- pagina ---------- */

export function HeatingPage({ prices }: { prices: HeatingPrices }) {
  const fetchQ = useCallback(() => api.adaxQuarters(), []);
  const fetchAdax = useCallback(() => api.adax(), []);
  const quarters = usePoll<AdaxQuartersData>(fetchQ, 3 * 60_000);
  const adax = usePoll<AdaxData>(fetchAdax, 10 * 60_000);
  const now = useNow(60_000);
  const model = useMemo(() => (quarters.data ? buildModel(quarters.data, now) : null), [quarters.data, now]);
  const totals = useMemo(() => adaxDayTotals(adax.data, now), [adax.data, now]);

  if (!quarters.data && !quarters.error) return <p className="hint">Radiatoren ophalen…</p>;
  if (quarters.data && !quarters.data.configured) {
    return (
      <Card title="Verwarming" subtitle="Nog niet gekoppeld">
        <p className="hint">
          Maak in de Adax-app (Account, Remote user client API) een credential en zet <code>ADAX_CLIENT_ID</code> en <code>ADAX_CLIENT_SECRET</code> in je lokale <code>.env</code>.
          Herstart daarna het dashboard; je radiatoren verschijnen hier per kwartier.
        </p>
      </Card>
    );
  }
  if (!model || !quarters.data) {
    return (
      <Card title="Verwarming" subtitle="Nog geen metingen">
        <p className="hint">{quarters.error ?? 'Zodra het dashboard een paar kwartier draait, verschijnen hier de eerste metingen van je radiatoren.'}</p>
      </Card>
    );
  }
  return (
    <div className="span-2 solar-page heating-page">
      <NowCard m={model} adaxTotals={totals} lastSample={quarters.data.lastSample} now={now} />
      {adax.data && <DaysCard m={model} adax={adax.data} prices={prices} now={now} />}
      <DayCard m={model} adaxTotals={totals} />
      <PatternCard m={model} />
      <AverageDayCard m={model} />
      <CoverageCard m={model} adaxTotals={totals} lastSample={quarters.data.lastSample} now={now} />
    </div>
  );
}
