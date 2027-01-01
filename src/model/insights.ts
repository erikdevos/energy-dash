import { run } from './costs';
import { KEUZE, priceLabel } from './defaults';
import { BATTERIJ, FLEX_OVERDAG, metBatterij } from './keuzes';
import type { Settlement } from './settlement';
import type { Outcome, Scenario, YearData } from './types';

/*
 * Slimme inzichten: korte, concrete conclusies uit het model, in gewone taal.
 * Elk inzicht heeft één kerngetal en verwijst waar nodig naar het tabblad met de details.
 */

export interface Insight {
  id: string;
  tone: 'good' | 'bad' | 'info';
  title: string;
  value: string;
  text: string;
  tab?: 'doel' | 'nu' | 'verbruik' | 'scenarios' | 'leveranciers' | 'apparaten' | 'gegevens';
}

const eur = (v: number) => `€ ${Math.round(Math.abs(v)).toLocaleString('nl-NL')}`;
const kwh = (v: number) => `${Math.round(v).toLocaleString('nl-NL')} kWh`;

interface Input {
  /** jouw scenario (met de plannen die aan staan) */
  scenario: Scenario;
  /** je huidige situatie */
  start: Scenario;
  /** je huidige situatie doorgerekend: contract van nu, zonder je plannen */
  nowOutcome: Outcome;
  data: YearData;
  settlement: Settlement | null;
  /** prijs per kWh van het net (incl. belasting) voor euro-indicaties */
  pricePerKwh: number;
}

export function buildInsights({ scenario, start, nowOutcome, data, settlement, pricePerKwh }: Input): Insight[] {
  const out: Insight[] = [];
  const cost = (s: Scenario) => run(s, data).total;

  // 1. Past het voorschot bij wat je nu betaalt, en bij een jaar met je plannen?
  const perYear = KEUZE.voorschotPerMaand * 12;
  const dyn = cost(scenario);
  const short = nowOutcome.total - perYear;
  out.push({
    id: 'voorschot',
    tone: short > 25 ? 'bad' : 'good',
    title: short > 25 ? 'Je voorschot is zonder je plannen te laag' : 'Je voorschot dekt een gewoon jaar',
    value: short > 25 ? `${eur(short)} tekort` : `${eur(KEUZE.voorschotPerMaand)} per maand`,
    text: `${short > 25 ? `per jaar: je betaalt ${eur(KEUZE.voorschotPerMaand)} per maand vooruit en het model komt zonder plannen op ${eur(nowOutcome.total)} per jaar.` : `is ${eur(perYear)} per jaar; het model komt zonder plannen op ${eur(nowOutcome.total)}.`} Met de plannen die aan staan wordt het ${eur(dyn)}. Gerekend met de beursprijzen van ${priceLabel(data.priceYear)} en een gewone winter; een koudere winter of een stilstaande pelletkachel kost al gauw € 150 tot € 200 extra.`,
    tab: 'doel',
  });

  // 2. Winterverbruik: verwarming
  const winter = [10, 11, 0, 1, 2];
  const heatWinter = winter.reduce((a, m) => a + nowOutcome.components.verwarming[m], 0);
  const winterTotal = winter.reduce((a, m) => a + Object.values(nowOutcome.components).reduce((x, arr) => x + arr[m], 0), 0);
  out.push({
    id: 'stoken',
    tone: 'bad',
    title: 'Elektrisch stoken weegt zwaar in de winter',
    value: kwh(heatWinter),
    text: `van november t/m maart, ${Math.round((heatWinter / Math.max(1, winterTotal)) * 100)}% van je winterstroom (ca. ${eur(heatWinter * pricePerKwh)} als je het van het net haalt). Dat is het model met een werkende pelletkachel; de Adax-radiatoren verbruiken nu meer, zie de tab Verwarming.`,
    tab: 'verbruik',
  });

  // 3. Boiler
  const boilerYear = nowOutcome.components.boiler.reduce((a, b) => a + b, 0);
  const withHpBoiler: Scenario = { ...scenario, verbruik: { ...scenario.verbruik, boiler: 'warmtepomp', warmwaterTiming: 'zon' } };
  const boilerSaving = dyn - cost(withHpBoiler);
  out.push({
    id: 'boiler',
    tone: 'info',
    title: 'Je oude boiler is een stille grootverbruiker',
    value: kwh(boilerYear),
    text: `per jaar. Een warmtepompboiler die op zonuren opwarmt, scheelt ca. ${eur(boilerSaving)} per jaar.`,
    tab: 'doel',
  });

  // 4. Verschuiven naar overdag
  const shifted = { ...scenario, verbruik: { ...scenario.verbruik, flexNaarZon: Math.max(scenario.verbruik.flexNaarZon, FLEX_OVERDAG) } };
  const notShifted = { ...scenario, verbruik: { ...scenario.verbruik, flexNaarZon: start.verbruik.flexNaarZon } };
  const shiftSaving = cost(notShifted) - cost(shifted);
  out.push({
    id: 'verschuiven',
    tone: 'good',
    title: 'Was, droger en vaatwasser overdag levert nu geld op',
    value: `${eur(shiftSaving)} per jaar`,
    text: `als ${Math.round(FLEX_OVERDAG * 100)}% overdag draait. Zonder saldering is een kWh die je zelf gebruikt meer waard dan een kWh die je teruglevert.`,
    tab: 'nu',
  });

  // 6. Batterij
  if (!scenario.batterij.aan) {
    const withBat = metBatterij(scenario);
    const batSaving = dyn - cost(withBat);
    const years = batSaving > 0 ? BATTERIJ.aanschafprijs / batSaving : Infinity;
    out.push({
      id: 'batterij',
      tone: years < 10 ? 'good' : 'info',
      title: `Thuisbatterij van ${BATTERIJ.nominaalKwh} kWh: wat hij oplevert`,
      value: `${eur(batSaving)} per jaar`,
      text:
        batSaving > 0
          ? `besparing; terugverdiend in ca. ${Math.round(years)} jaar bij ${eur(BATTERIJ.aanschafprijs)}, bij perfecte aansturing.`
          : 'levert in jouw situatie niets op.',
      tab: 'scenarios',
    });
  }

  // 7. Eindafrekening van het oude contract
  if (settlement) {
    out.push({
      id: 'eindnota',
      tone: settlement.saldo <= 0 ? 'good' : 'bad',
      title: 'Eindafrekening van je oude contract',
      value: settlement.saldo <= 0 ? `${eur(settlement.saldo)} terug` : `${eur(settlement.saldo)} bijbetalen`,
      text: settlement.eindstand ? 'verwacht, op basis van je meterstanden op 1 januari.' : 'verwacht volgens het model; de meterstand op 1 januari ontbreekt.',
      tab: 'gegevens',
    });
  }
  return out;
}
