import { useCallback, useMemo, useState } from 'react';
import { api, type Aanbieding, type MeterDagen } from '../lib/api';
import { usePoll } from '../lib/usePoll';
import type { Scenario } from '../model/types';
import { Card } from './Card';
import { fmt, niceTicks } from './charts/scale';
import '../styles/winter.css';

/*
 * Wat als de winter tegenvalt? De afname in de winter schommelt veel van jaar tot jaar (vooral door hoeveel de pelletkachel doet),
 * en de winter bepaalt de kosten onder een dynamisch contract. Deze kaart rekent de laatste twaalf maanden na met de gemiddelde
 * prijzen uit je Zonneplan-aanbod (energiebelasting en netbeheer van je contract nu, want het aanbod rekende nog met 2026), en vervangt dan de winterperiode door die van eerdere jaren. Het is een benadering met vaste
 * gemiddelde tarieven per kWh: de echte prijs per uur (duurder in winteravonden) zit er niet in.
 */

const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const eur = (v: number) => `€ ${Math.round(v).toLocaleString('nl-NL')}`;
const addYears = (d: string, n: number) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

interface Rates {
  perKwhImp: number;
  perKwhExp: number;
  perMonthFixed: number;
  offerYear: number;
  offerMonth: number;
  offerImp: number;
}

function ratesFrom(a: Aanbieding, { belasting: b }: Scenario): Rates {
  const r = a.regels;
  return {
    perKwhImp: r.verbruik / a.afnameKwh + b.energiebelasting,
    perKwhExp: -(r.terugleververgoeding + r.zonnebonus + r.ebTeruggave) / a.terugKwh,
    perMonthFixed: (r.inkoopvergoeding + r.vasteKosten + b.netbeheerPerJaar - b.vermindering) / 12,
    offerYear: a.jaarkosten,
    offerMonth: a.perMaand,
    offerImp: a.afnameKwh,
  };
}

type Day = MeterDagen['days'][number];
const imp = (d: Day) => d.afnameNormaal + d.afnameDal;
const exp = (d: Day) => d.terugNormaal + d.terugDal;

function model(meter: MeterDagen, rates: Rates) {
  const days = meter.days.slice(-365);
  if (days.length < 330) return null;
  const through = days[days.length - 1].d;
  const cost = (i: number, e: number) => i * rates.perKwhImp - e * rates.perKwhExp + rates.perMonthFixed * 12;
  const sum = (a: Day[], f: (d: Day) => number) => a.reduce((s, d) => s + f(d), 0);
  const i12 = sum(days, imp);
  const e12 = sum(days, exp);
  const now = cost(i12, e12);

  // winterperiode: 1 november tot en met de laatste dag, of de hele afgelopen winter buiten het seizoen
  const y = Number(through.slice(0, 4));
  const m = Number(through.slice(5, 7));
  const inSeason = m >= 11 || m <= 3;
  const wFrom = inSeason ? `${m >= 11 ? y : y - 1}-11-01` : `${y - 1}-11-01`;
  const wTo = inSeason ? through : `${y}-03-31`;
  const seg = days.filter((d) => d.d >= wFrom && d.d <= wTo);
  const alt = [1, 2]
    .map((k) => {
      const a = meter.days.filter((d) => d.d >= addYears(wFrom, -k) && d.d <= addYears(wTo, -k));
      if (a.length < seg.length * 0.9 || seg.length < 20) return null;
      const f = seg.length / a.length;
      const wi = sum(a, imp) * f;
      const we = sum(a, exp) * f;
      return { label: addYears(wFrom, -k).slice(0, 4) === addYears(wTo, -k).slice(0, 4) ? addYears(wFrom, -k).slice(0, 4) : `${addYears(wFrom, -k).slice(0, 4)}–${addYears(wTo, -k).slice(2, 4)}`, imp: i12 - sum(seg, imp) + wi, exp: e12 - sum(seg, exp) + we, perDay: wi / seg.length };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .map((x) => ({ ...x, eur: cost(x.imp, x.exp) }));

  // kosten per maand en de achterstand ten opzichte van het voorschot
  const byMonth = new Map<string, { imp: number; exp: number; n: number }>();
  for (const d of days) {
    const k = d.d.slice(0, 7);
    const b = byMonth.get(k) ?? byMonth.set(k, { imp: 0, exp: 0, n: 0 }).get(k)!;
    b.imp += imp(d);
    b.exp += exp(d);
    b.n++;
  }
  let cum = 0;
  const months = [...byMonth].map(([k, b]) => {
    // een maand aan het begin of eind van de reeks is vaak maar deels gemeten: voorschot en vaste kosten naar rato
    const dim = new Date(Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0)).getUTCDate();
    const part = Math.min(1, b.n / dim);
    const c = b.imp * rates.perKwhImp - b.exp * rates.perKwhExp + rates.perMonthFixed * part;
    cum += c - rates.offerMonth * part;
    return { key: k, label: MONTHS[Number(k.slice(5)) - 1], cost: c, cum, n: b.n, part };
  });
  const peak = months.reduce((a, b) => (b.cum > a.cum ? b : a));
  return { through, i12, e12, now, seg: { from: wFrom, to: wTo, days: seg.length, perDay: sum(seg, imp) / Math.max(1, seg.length) }, alt, months, peak };
}

export function WinterRiskCard({ contract }: { contract: Scenario }) {
  const fetchMeter = useCallback(() => api.meterDagen(), []);
  const fetchOffer = useCallback(() => api.aanbiedingen(), []);
  const meter = usePoll<MeterDagen>(fetchMeter, 30 * 60_000);
  const offers = usePoll<{ aanbiedingen: Aanbieding[] }>(fetchOffer, 30 * 60_000);
  const [hover, setHover] = useState<number | null>(null);
  const offer = useMemo(() => offers.data?.aanbiedingen.filter((a) => a.contractId === 'zonneplan').sort((a, b) => b.datum.localeCompare(a.datum))[0], [offers.data]);
  const m = useMemo(() => (meter.data && offer ? model(meter.data, ratesFrom(offer, contract)) : null), [meter.data, offer, contract]);

  const title = 'Wat als de winter tegenvalt?';
  if (!offer || !m) {
    return (
      <Card title={title} className="span-2">
        <p className="hint">{meter.error ?? offers.error ?? (meter.data && offers.data ? 'Voor deze kaart zijn een Zonneplan-aanbod en minstens elf maanden meterstanden nodig.' : 'Gegevens ophalen…')}</p>
      </Card>
    );
  }
  const rates = ratesFrom(offer, contract);
  const rows = [{ label: 'laatste 12 maanden', value: m.now, sub: `${fmt.int(m.i12)} kWh afname` }, ...m.alt.map((a) => ({ label: `winter als ${a.label}`, value: a.eur, sub: `${fmt.int(a.imp)} kWh afname` }))];
  const W = 760;
  const H = 190;
  const PAD = { l: 44, r: 10, t: 12, b: 30 };
  const ticks = niceTicks(Math.min(0, ...m.months.map((x) => x.cost)), Math.max(...m.months.map((x) => x.cost), rates.offerMonth), 4);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const slot = (W - PAD.l - PAD.r) / m.months.length;
  const bw = Math.min(40, slot * 0.7);
  const hv = hover !== null ? m.months[hover] : null;

  return (
    <Card
      title={title}
      className="span-2"
      subtitle={`De laatste 12 maanden (t/m ${m.through}) nagerekend met de gemiddelde prijzen uit je ${offer.leverancier}-aanbod van ${offer.datum}.`}
    >
      <div className="winter-rows">
        {rows.map((r) => (
          <div key={r.label} className="winter-row">
            <div className="winter-row-label">{r.label}</div>
            <div className="winter-row-value">{eur(r.value)}</div>
            <div className="winter-row-sub">
              {r.sub}
              {r.value - rates.offerYear > 25 ? ` · ${eur(r.value - rates.offerYear)} boven het aanbod` : ''}
            </div>
          </div>
        ))}
        <div className="winter-row winter-offer">
          <div className="winter-row-label">je aanbod</div>
          <div className="winter-row-value">{eur(rates.offerYear)}</div>
          <div className="winter-row-sub">{fmt.int(rates.offerImp)} kWh afname</div>
        </div>
      </div>
      <p className="hint">
        De winterperiode in deze berekening loopt van {m.seg.from} t/m {m.seg.to} ({m.seg.days} dagen), met nu gemiddeld {fmt.one(m.seg.perDay)} kWh afname per dag. De rijen met een eerdere winter nemen alleen die periode over en laten de rest van het jaar zoals het was.
      </p>

      <div className="solar-readout" aria-live="polite">
        {hv ? (
          <>
            <strong>{hv.label}</strong>: {hv.part < 1 ? `(${hv.n} dagen gemeten) ` : ''}kosten ≈ {eur(hv.cost)} tegen {eur(offer.perMaand * hv.part)} voorschot · achterstand tot dan toe {eur(hv.cum)}
          </>
        ) : (
          <>
            Maandkosten tegen voorschot: de achterstand piekt in <strong>{m.peak.label}</strong> op ongeveer <strong>{eur(m.peak.cum)}</strong> (de stippellijn is het voorschot).
          </>
        )}
      </div>
      <svg className="winter-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Maandkosten tegenover het voorschot" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="solar-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="solar-axis">
              {fmt.int(t)}
            </text>
          </g>
        ))}
        {m.months.map((b, i) => {
          const x = PAD.l + i * slot + (slot - bw) / 2;
          const top = y(Math.max(0, b.cost));
          const bottom = y(Math.min(0, b.cost));
          return (
            <g key={b.key} opacity={hover === null || hover === i ? 1 : 0.55}>
              <rect x={x} y={top} width={bw} height={Math.max(0.5, bottom - top)} fill={b.cost >= 0 ? 'var(--series-1)' : 'var(--series-3)'} rx={2} />
              <text x={x + bw / 2} y={H - 14} textAnchor="middle" className="solar-axis">
                {b.label}
              </text>
              {b.part < 1 && (
                <text x={x + bw / 2} y={H - 3} textAnchor="middle" className="solar-axis winter-days">
                  {b.n} d
                </text>
              )}
              <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={H - PAD.t - PAD.b} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
        <line x1={PAD.l} x2={W - PAD.r} y1={y(offer.perMaand)} y2={y(offer.perMaand)} className="winter-offer-line" />
      </svg>
      <p className="hint">
        Gerekend met vaste gemiddelden uit het aanbod, met de energiebelasting en netbeheerkosten van 2027 (het aanbod zelf gebruikte nog die van 2026): {fmt.perKwh(rates.perKwhImp)} per kWh afname (verbruik plus energiebelasting), {fmt.perKwh(rates.perKwhExp)} per kWh teruglevering (inclusief zonnebonus) en {fmt.eur2(rates.perMonthFixed)} per maand
        aan vaste kosten na aftrek van de vermindering. De echte prijs per uur is in winteravonden hoger en in zonnige middagen lager, dus de werkelijke uitkomst wijkt af. Het verloop per maand laat zien hoeveel buffer je in
        de winter nodig hebt als het voorschot vast blijft; hoe Zonneplan afrekent weet ik niet. De kosten van deze winter zijn hoger doordat de pelletkachel een tijd stuk was.
      </p>
    </Card>
  );
}
