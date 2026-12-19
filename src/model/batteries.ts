/*
 * Populaire budget-thuisbatterijen (plug-in), stand 1 december 2026.
 * Alleen gegevens die op een winkel- of fabrikantpagina zijn gelezen. Prijzen zijn momentopnames en vaak actieprijzen:
 * controleer ze voor je bestelt. `null` = geen prijs gevonden die te verifiëren was.
 */

export interface BatteryConfig {
  label: string;
  /** nominale capaciteit (kWh) zoals de fabrikant of winkel die noemt */
  kwh: number;
  /** bruikbare capaciteit (kWh), als de bron die noemt; het model rekent hiermee */
  bruikbaar?: number;
  /** euro incl. BTW, of null als onbekend */
  prijs: number | null;
  prijsNoot: string;
}

export interface BatteryModel {
  id: string;
  merk: string;
  model: string;
  /** afgifte aan het huis via een gewoon stopcontact (kW) */
  kwStopcontact: number;
  /** hoger vermogen op een eigen groep of met vakman (kW), indien bekend */
  kwGroep?: number;
  configs: BatteryConfig[];
  bron: string;
  opmerking: string;
}

export const BATTERIJ_STAND = '1 december 2026';

export const BATTERIJEN: BatteryModel[] = [
  {
    id: 'marstek-venus-e-3',
    merk: 'Marstek',
    model: 'Venus E 3.0',
    kwStopcontact: 0.8,
    kwGroep: 2.5,
    configs: [{ label: '1 batterij', kwh: 5.12, bruikbaar: 4.6, prijs: 1099, prijsNoot: '123accu.nl, incl. P1-meter, geen actie getoond' }],
    bron: 'https://www.123accu.nl/Marstek-Venus-E-3-0-plug-in-thuisbatterij-i57624.html',
    opmerking:
      'Ruim 4,6 kWh bruikbaar (90%). Op dynamische tarieven via de P1-meter en de Marstek-app. Uitbreiden: bronnen verschillen (3 modules of 9 modules).',
  },
  {
    id: 'zendure-2400-ac-plus',
    merk: 'Zendure',
    model: 'SolarFlow 2400 AC+',
    kwStopcontact: 0.8,
    kwGroep: 2.4,
    configs: [
      { label: 'basis', kwh: 2.4, prijs: 944.82, prijsNoot: 'Zendure BE-shop, actie (Cyber Monday), BTW niet expliciet' },
      { label: 'basis + 1 module', kwh: 5.28, prijs: 1645.78, prijsNoot: 'Zendure BE-shop, actie, BTW niet expliciet' },
      { label: 'basis + 2 modules', kwh: 8.16, prijs: 2346.74, prijsNoot: 'Zendure BE-shop, actie, BTW niet expliciet' },
    ],
    bron: 'https://be.zendure.com/en/pages/sale',
    opmerking:
      'AC-gekoppeld (geen paneel-ingang). Modules van 2,88 kWh, tot 16,8 kWh in totaal. 800 W in balkonmodus, tot 2,4 kW met een installateur. Prijzen komen uit de Belgische shop, niet uit Nederland.',
  },
  {
    id: 'zendure-800-pro',
    merk: 'Zendure',
    model: 'SolarFlow 800 Pro',
    kwStopcontact: 0.8,
    configs: [{ label: '1 batterij', kwh: 1.92, prijs: 969, prijsNoot: 'zendure.nl, actieprijs (normaal € 1.279); niet zelf kunnen openen, alleen via zoekresultaat' }],
    bron: 'https://www.zendure.nl/collections/all',
    opmerking: 'Uit te breiden met AB2000X-modules van 1,92 kWh (prijs per module ca. € 600 tot € 680; maximum per systeem niet bevestigd).',
  },
  {
    id: 'anker-e2700-pro',
    merk: 'Anker SOLIX',
    model: 'Solarbank 3 E2700 Pro',
    kwStopcontact: 0.8,
    configs: [{ label: 'met 1 BP2700 (5,4 kWh)', kwh: 5.4, prijs: 2099, prijsNoot: 'MediaMarkt NL, actie (adviesprijs € 2.699), zonder panelen' }],
    bron: 'https://www.mediamarkt.nl/nl/product/_anker-solix-solarbank-3-e2700-pro-met-bp270054-kwh-solar-batterij-grijs-165909772.html',
    opmerking:
      'Hybride (ingang voor panelen) met AC. Tot 5 BP2700 erbij, 16,1 kWh in totaal. Dynamisch tarief in de Anker-app. Hoger vermogen vraagt meerdere units en een installateur.',
  },
  {
    id: 'anker-e1600-pro',
    merk: 'Anker SOLIX',
    model: 'Solarbank 2 E1600 Pro',
    kwStopcontact: 0.8,
    configs: [{ label: '1 batterij', kwh: 1.6, prijs: null, prijsNoot: 'geen verifieerbare Nederlandse prijs gevonden (een winkel noemt ca. € 1.599 met 25% korting)' }],
    bron: 'https://www.ankersolix.com/nl/products/a17c2',
    opmerking: 'Uit te breiden met BP1600 tot 9,6 kWh. Prijs van uitbreidingen niet gevonden.',
  },
];

/** Rendement (heen en terug) waarmee de vergelijking rekent; een aanname, geen fabrieksopgave. */
export const BATTERIJ_RENDEMENT = 0.85;

/** Instellingen voor het scenario, voor de eerste uitvoering van een model: bruikbare capaciteit, vermogen op een eigen groep (of stopcontact), prijs. */
export function batteryScenario(id: string, groep: boolean) {
  const m = BATTERIJEN.find((x) => x.id === id);
  const c = m?.configs[0];
  if (!m || !c || c.prijs === null) return null;
  return {
    aan: true,
    capaciteitKwh: c.bruikbaar ?? c.kwh,
    vermogenKw: groep && m.kwGroep ? m.kwGroep : m.kwStopcontact,
    rendement: BATTERIJ_RENDEMENT,
    strategie: 'dynamisch' as const,
    aanschafprijs: c.prijs,
  };
}
