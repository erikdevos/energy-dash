/*
 * Aanvulling van de gaten in de kwartiermetingen van de Adax-radiatoren met een schatting. De schatting staat altijd los van wat
 * gemeten is: een kwartier krijgt óf een meting (wh), óf een schatting (est), nooit allebei, en de bron van de schatting staat erbij.
 *
 *  d  het dagtotaal van Adax (04:00 tot 04:00) minus wat we gemeten hebben, verdeeld over de ontbrekende kwartieren van die dag
 *     volgens het gebruikelijke dagverloop van die radiator. Zo klopt de dag met Adax, ook al is de verdeling een schatting.
 *  p  alleen het gebruikelijke dagverloop, geschaald naar het niveau van de kwartieren die wel bekend zijn op die dag. Dit is de
 *     vervolgens-de-lijn-schatting voor dagen waarvan Adax het dagtotaal niet (meer) geeft, zoals vandaag en dagen ouder dan een week.
 *
 * Het gebruikelijke dagverloop komt alleen uit gemeten of afgeleide kwartieren, nooit uit eerdere schattingen.
 */

const MIN = 60_000;
const QUARTER = 15 * MIN;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TZ = 'Europe/Amsterdam';
/** Minimaal aantal bekende kwartieren van een radiator voordat we iets durven te schatten. */
const MIN_KNOWN = 192;

export interface EstimateInput {
  /** eerste kwartier (ms) en aantal kwartieren */
  from: number;
  n: number;
  /** begin van het lopende kwartier (ms): dat is nog niet voorbij en krijgt geen schatting */
  currentQuarter: number;
  rooms: Array<{ id: string; wh: Array<number | null> }>;
  /** dagtotalen van Adax per ruimte: begin van de Adax-dag (ms) naar Wh */
  dayTotals: Map<string, Array<[number, number]>>;
  /** moment van de laatste synchronisatie van de dagtotalen (ms): een dag die daarna eindigt, is nog niet af */
  totalsAt: number | null;
}

export interface Estimate {
  /** Wh in dat kwartier als schatting; null = geen schatting (gemeten, of niets om op te baseren) */
  est: Array<number | null>;
  /** per kwartier één teken: d = dagtotaal van Adax, p = dagverloop, - = geen schatting */
  es: string;
}

const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function offsetAt(ms: number): number {
  const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

/** Verdeel `total` over `weights`, met een maximum per plek; wat boven het maximum uitkomt gaat naar de rest. */
export function spread(weights: number[], total: number, cap: number): number[] {
  const out = weights.map(() => 0);
  let left = total;
  let open = weights.map((_, i) => i);
  for (let round = 0; round < 4 && left > 1e-9 && open.length; round++) {
    const sum = open.reduce((s, i) => s + weights[i], 0);
    if (sum <= 0) {
      for (const i of open) out[i] += Math.min(cap - out[i], left / open.length);
      return out;
    }
    const next: number[] = [];
    let used = 0;
    for (const i of open) {
      const add = (left * weights[i]) / sum;
      const room = cap - out[i];
      if (add > room) {
        out[i] += room;
        used += room;
      } else {
        out[i] += add;
        used += add;
        next.push(i);
      }
    }
    left -= used;
    open = next;
  }
  return out;
}

export function estimateGaps(input: EstimateInput): Map<string, Estimate> {
  const { from, n, currentQuarter, rooms, dayTotals, totalsAt } = input;
  const out = new Map<string, Estimate>();

  // lokale tijd van elk kwartier: slot in het etmaal (0 tot 95) en de Adax-dag (04:00 tot 04:00)
  const offByHour = new Map<number, number>();
  const offset = (t: number) => {
    const h = Math.floor(t / HOUR);
    let o = offByHour.get(h);
    if (o === undefined) offByHour.set(h, (o = offsetAt(h * HOUR)));
    return o;
  };
  const slot = new Uint8Array(n);
  const win = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const t = from + i * QUARTER;
    const local = t + offset(t);
    slot[i] = Math.floor((((local % DAY) + DAY) % DAY) / QUARTER);
    win[i] = Math.floor((local - 4 * HOUR) / DAY);
  }
  const winOfTime = (t: number) => Math.floor((t + offset(t) - 4 * HOUR) / DAY);

  for (const room of rooms) {
    const est: Array<number | null> = new Array(n).fill(null);
    const es: string[] = new Array(n).fill('-');
    out.set(room.id, { est, es: es.join('') });
    const wh = room.wh;

    // het gebruikelijke dagverloop van deze radiator: gemiddelde per kwartier van de dag, afgevlakt over een uur
    const sum = new Float64Array(96);
    const cnt = new Float64Array(96);
    let known = 0;
    let maxQ = 0;
    for (let i = 0; i < n; i++) {
      const v = wh[i];
      if (v === null) continue;
      sum[slot[i]] += v;
      cnt[slot[i]]++;
      known++;
      if (v > maxQ) maxQ = v;
    }
    if (known < MIN_KNOWN || maxQ <= 0) continue;
    const overall = [...sum].reduce((a, b) => a + b, 0) / Math.max(1, [...cnt].reduce((a, b) => a + b, 0));
    const profile = new Float64Array(96);
    for (let s = 0; s < 96; s++) {
      let a = 0;
      let c = 0;
      for (let d = -2; d <= 2; d++) {
        const k = (s + d + 96) % 96;
        a += sum[k];
        c += cnt[k];
      }
      // te weinig metingen op dit tijdstip: val terug op een voorzichtig gemiddelde
      profile[s] = c >= 3 ? a / c : overall * 0.5;
    }
    const floor = Math.max(0.05, overall * 0.05);
    const weight = (i: number) => profile[slot[i]] + floor;

    // per Adax-dag: bekende en ontbrekende kwartieren
    const byWin = new Map<number, { known: number[]; gap: number[] }>();
    for (let i = 0; i < n; i++) {
      const w = byWin.get(win[i]) ?? byWin.set(win[i], { known: [], gap: [] }).get(win[i])!;
      if (wh[i] !== null) w.known.push(i);
      else if (from + (i + 1) * QUARTER <= currentQuarter) w.gap.push(i);
    }
    const totals = new Map<number, number>();
    for (const [t, v] of dayTotals.get(room.id) ?? []) {
      const end = t + DAY;
      if (totalsAt !== null && end <= totalsAt) totals.set(winOfTime(t), v);
    }

    for (const [w, { known: kn, gap }] of byWin) {
      if (!gap.length) continue;
      const measured = kn.reduce((s, i) => s + (wh[i] as number), 0);
      const total = totals.get(w);
      if (total !== undefined) {
        const missing = Math.max(0, total - measured);
        const parts2 = spread(gap.map(weight), missing, maxQ);
        gap.forEach((i, k) => {
          est[i] = Math.round(parts2[k] * 10) / 10;
          es[i] = 'd';
        });
      } else if (kn.length >= 8) {
        // geen dagtotaal: het gebruikelijke verloop op het niveau van wat die dag wel gemeten is. Zonder metingen die dag schatten we niets.
        const expected = kn.reduce((s, i) => s + weight(i), 0);
        const f = expected > 0 ? Math.max(0.25, Math.min(3, measured / expected)) : 1;
        for (const i of gap) {
          est[i] = Math.round(Math.min(maxQ, weight(i) * f) * 10) / 10;
          es[i] = 'p';
        }
      }
    }
    out.set(room.id, { est, es: es.join('') });
  }
  return out;
}
