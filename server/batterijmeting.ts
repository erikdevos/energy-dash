/*
 * Rendement per vermogen en stand-by van de thuisbatterij, opgebouwd uit losse metingen.
 *
 * Rendement: de batterij meldt het vermogen aan het stopcontact (AC) en dat van de accu zelf (DC). Het verschil is wat de
 * omvormer verbruikt. Dat tellen we op per vermogensklasse, apart voor laden en leveren. Het kleine verlies in de cellen zelf zit
 * hier niet in; het totale rendement (geleverd gedeeld door geladen) wel. AC en DC verversen niet even snel, dus alleen metingen
 * waarin het vermogen vrijwel gelijk bleef, tellen mee.
 *
 * Stand-by: in rust tellen we wat de batterij van het net vraagt, en hoeveel de lading zakt. De lading komt in hele procenten,
 * dus dat laatste doen we alleen over lange rustperiodes.
 */

/** ondergrens van elke vermogensklasse (W aan het stopcontact) */
export const KLASSEN = [25, 100, 200, 300, 500, 700, 1000];
/** onder dit vermogen rekenen we de batterij als "in rust" wanneer hij zelf geen status meldt */
const RUST_W = 25;
/** meer dan dit in rust is geen stand-by, maar een apparaat op het noodstroomstopcontact */
const RUST_MAX_W = 100;
/** langer dan dit tussen twee metingen: het stuk ertussen telt niet mee */
const MAX_GAT = 60_000;
/** de lading beweegt na het laden of leveren nog even na */
const BEZINKEN = 10 * 60_000;
const MIN_RUST = 3 * 3_600_000;
const UUR = 3_600_000;

export interface MeetPunt {
  t: number;
  /** aan het stopcontact (W): plus = laden, min = leveren */
  w: number | null;
  /** vermogen van de accu (W); het teken verschilt per bron en telt niet */
  dcW: number | null;
  /** 1001 = laden, 1002 = leveren, anders in rust; null = onbekend */
  state: number | null;
  soc: number | null;
  capKwh: number | null;
}

/** Eén dag, alles in Wh en uren. */
export interface MeetDag {
  d: string;
  /** per klasse: geladen AC, geladen DC, geleverd AC, geleverd DC */
  k: Array<[number, number, number, number]>;
  /** uren in rust en wat er toen van het net kwam */
  rustUur: number;
  rustNet: number;
  /** uren in lange rustperiodes en hoeveel lading toen verdween */
  accuUur: number;
  accuWh: number;
}

/** Een lopende rustperiode. */
export interface Rust {
  van: number;
  /** eerste meting na het bezinken */
  ijk: { t: number; soc: number } | null;
  laatst: { t: number; soc: number; capKwh: number } | null;
}

export interface MeetStand {
  dag: MeetDag;
  rust: Rust | null;
}

export interface Meting {
  /** dagen met metingen in dit overzicht */
  days: number;
  /** alleen klassen waarin iets gemeten is, in kWh; to = null: geen bovengrens */
  classes: Array<{ from: number; to: number | null; inAc: number; inDc: number; outAc: number; outDc: number }>;
  /** gemiddeld verbruik in rust (W), uit het net en uit de accu; null = nog niet te zeggen */
  standby: { hours: number; netW: number | null; accuW: number | null };
}

export const nieuweDag = (d: string): MeetDag => ({ d, k: KLASSEN.map(() => [0, 0, 0, 0]), rustUur: 0, rustNet: 0, accuUur: 0, accuWh: 0 });

const klasse = (w: number) => KLASSEN.findLastIndex((from) => w >= from);

function inRust(p: MeetPunt): boolean {
  if (p.w === null || Math.abs(p.w) >= RUST_MAX_W) return false;
  return p.state === null ? Math.abs(p.w) < RUST_W : p.state !== 1001 && p.state !== 1002;
}

/** Sluit een rustperiode af en telt het ladingsverlies bij de dag, als hij lang genoeg duurde. */
function sluitRust(dag: MeetDag, rust: Rust | null) {
  if (!rust?.ijk || !rust.laatst) return;
  const duur = rust.laatst.t - rust.ijk.t;
  if (duur < MIN_RUST) return;
  dag.accuUur += duur / UUR;
  // een lading die in rust iets omhoog kruipt is een correctie van de meter; die middelt zo weer uit
  dag.accuWh += ((rust.ijk.soc - rust.laatst.soc) / 100) * rust.laatst.capKwh * 1000;
}

/**
 * Verwerkt één meting. Geeft de nieuwe stand, en de vorige dag als die net is afgesloten.
 * `prev` is de meting hiervoor, `d` de datum van deze meting.
 */
export function verwerk(stand: MeetStand | undefined, prev: MeetPunt | undefined, p: MeetPunt, d: string): { stand: MeetStand; klaar: MeetDag | null } {
  const s: MeetStand = stand ? structuredClone(stand) : { dag: nieuweDag(d), rust: null };
  const dt = prev ? p.t - prev.t : 0;
  const sluitAan = prev !== undefined && dt > 0 && dt <= MAX_GAT;

  if (!sluitAan) {
    sluitRust(s.dag, s.rust);
    s.rust = null;
  }
  let klaar: MeetDag | null = null;
  if (s.dag.d !== d) {
    // over middernacht heen: de rustperiode hoort bij de dag waarop hij begon, daarna begint een nieuwe
    sluitRust(s.dag, s.rust);
    s.rust = null;
    klaar = s.dag;
    s.dag = nieuweDag(d);
  }

  if (!inRust(p)) {
    sluitRust(s.dag, s.rust);
    s.rust = null;
  } else {
    s.rust ??= { van: p.t, ijk: null, laatst: null };
    if (p.soc !== null && p.capKwh !== null && p.t - s.rust.van >= BEZINKEN) {
      s.rust.ijk ??= { t: p.t, soc: p.soc };
      s.rust.laatst = { t: p.t, soc: p.soc, capKwh: p.capKwh };
    }
  }

  if (sluitAan && p.w !== null && prev.w !== null) {
    const uur = dt / UUR;
    if (inRust(p) && inRust(prev)) {
      s.dag.rustUur += uur;
      s.dag.rustNet += Math.max(0, p.w) * uur;
    } else if (!inRust(p) && p.dcW !== null && Math.sign(p.w) === Math.sign(prev.w)) {
      const ac = Math.abs(p.w);
      const i = klasse(ac);
      if (i >= 0 && Math.abs(p.w - prev.w) <= Math.max(20, ac * 0.1)) {
        const k = s.dag.k[i];
        const o = p.w > 0 ? 0 : 2;
        k[o] += ac * uur;
        k[o + 1] += Math.abs(p.dcW) * uur;
      }
    }
  }
  return { stand: s, klaar };
}

/** Telt dagen op tot het overzicht voor de pagina. */
export function vatSamen(dagen: MeetDag[]): Meting | null {
  if (!dagen.length) return null;
  const som = nieuweDag('');
  for (const x of dagen) {
    x.k.forEach((k, i) => k.forEach((v, j) => (som.k[i][j] += v)));
    som.rustUur += x.rustUur;
    som.rustNet += x.rustNet;
    som.accuUur += x.accuUur;
    som.accuWh += x.accuWh;
  }
  const kwh = (wh: number) => Math.round(wh) / 1000;
  return {
    days: dagen.length,
    classes: som.k.flatMap(([inAc, inDc, outAc, outDc], i) =>
      inAc + outAc > 0 ? [{ from: KLASSEN[i], to: KLASSEN[i + 1] ?? null, inAc: kwh(inAc), inDc: kwh(inDc), outAc: kwh(outAc), outDc: kwh(outDc) }] : [],
    ),
    standby: {
      hours: Math.round(som.rustUur * 10) / 10,
      netW: som.rustUur >= 1 ? som.rustNet / som.rustUur : null,
      accuW: som.accuUur > 0 ? Math.max(0, som.accuWh / som.accuUur) : null,
    },
  };
}
