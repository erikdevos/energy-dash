import { KOZIJNEN_UITGEVOERD } from '../model/defaults';
import { AIRCO, BATTERIJ } from '../model/keuzes';
import { Card } from './Card';

const SOURCES: Array<[string, string, string]> = [
  ['Einde saldering per 1-1-2027, minimumvergoeding 50% t/m 2029', 'Wet beëindiging salderingsregeling, Stb. 2025, 17', 'https://zoek.officielebekendmakingen.nl/stb-2025-17.html'],
  ['Energiebelasting en vermindering 2026 en 2027', 'Rijksoverheid', 'https://www.rijksoverheid.nl/onderwerpen/energie-thuis/vraag-en-antwoord/opbouw-energierekening'],
  ['Tarieven in het Belastingplan 2027, aangenomen op 15 december 2026', 'Belastingplan 2027, fiscale sleuteltabel', 'https://www.rijksfinancien.nl/sites/default/files/bestanden/belastingplan-2027/pakket-belastingplan-2027/Fiscale-sleuteltabel-2027-incl-correctie-tarieven-energiebelasting-zelfstandigenaftrek.pdf'],
  ['Greenchoice tarieven (oude contract), terugleververgoeding en terugleverkosten', 'keuze.nl (Greenchoice publiceert zelf geen bedragen)', 'https://www.keuze.nl/energie/energieleveranciers/greenchoice'],
  ['Terugleververgoeding en -kosten 2027 per leverancier (o.a. Greenchoice 8,1 / 7,9 ct)', 'Energievergelijk.nl, 3-10-2026', 'https://www.energievergelijk.nl/nieuws/deze-5-energieleveranciers-betalen-in-2027-het-minst-voor-je-zonnestroom'],
  ['Daltarief Enexis Brabant/Limburg vanaf 21:00', 'Radar (AVROTROS)', 'https://radar.avrotros.nl/artikel/piek-en-daltarief-niet-overal-even-laat-in-nederland-34881'],
  ['Netbeheerkosten Liander 2026', 'Liander tarievenblad', 'https://www.liander.nl/-/media/files/tarieven/consument/2026/jaarlijkse-netwerkkosten-stroom-2026-v10.pdf'],
  ['Netbeheerkosten 2027: maximumtarieven van Enexis, Liander en Stedin, plus btw', 'ACM', 'https://www.acm.nl/nl/energie/elektriciteit-en-gas/energietarieven/netbeheerkosten'],
  ['Zonneplan dynamisch (jouw contract sinds 1-1-2027): prijsopbouw uit het aanbod van december 2026', 'Zonneplan', 'https://www.zonneplan.nl/energie/dynamisch-energiecontract'],
  ['Zonnebonus: 10% op teruglevering tussen zonsopkomst en zonsondergang, tot 7.500 kWh per jaar', 'Zonneplan', 'https://www.zonneplan.nl/energie/zonnebonus'],
  ['Dynamisch: inkoop- en verkoopvergoeding', 'Tibber', 'https://tibber.com/nl/energiecontract'],
  ['EPEX day-ahead uurprijzen', 'EnergyZero API', 'https://api.energyzero.nl'],
  ['Zonne-opwek en temperatuur per uur', 'PVGIS 5.3, EU JRC', 'https://re.jrc.ec.europa.eu/pvg_tools/en/'],
  ['Chargee Sparky Local API v1.1', 'Chargee support', 'https://support.chargee.energy/en/articles/14525475-how-do-i-use-sparky-s-local-api'],
];

const nl = (v: number) => v.toLocaleString('nl-NL');

const ASSUMPTIONS = [
  'Verbruiksprofielen (huishouden, wasmachine, warmtepomp, boiler) zijn gemodelleerde vormen, geen meetdata. Ze worden geschaald op je jaarnota\'s.',
  'Opwek en verbruik zijn afgestemd op je Greenchoice-jaarnota\'s. De opwek staat niet op de nota en is geschat uit afname en teruglevering, tot je de omvormeropbrengst invult.',
  'Dal: werkdagen vanaf 21:00 (Enexis Brabant/Limburg) of 23:00 tot 07:00, plus het weekend. Feestdagen tellen niet mee als dal.',
  'Dynamisch: afname tegen de beursprijs met BTW, plus inkoopvergoeding en energiebelasting. Teruglevering tegen de beursprijs zonder BTW, met de vergoeding en bonus uit het contract.',
  'De slimme batterij en de auto op goedkoopste uren kennen de prijzen en de zon van de komende 24 uur vooraf. In het echt valt de besparing daarom iets lager uit.',
  'EPEX-prijzen zijn uurgemiddelden. De markt en Zonneplan rekenen per kwartier, dus je nota wijkt iets af.',
  'Of terugleverkosten de vergoeding onder de wettelijke 50%-grens mogen drukken, is nog niet duidelijk. Het model telt ze gewoon op.',
  `De batterij is ${BATTERIJ.nominaalKwh} kWh (${nl(BATTERIJ.capaciteitKwh)} bruikbaar), ${nl(BATTERIJ.vermogenKw)} kW en ${Math.round(BATTERIJ.rendement * 100)}% rendement, voor € ${BATTERIJ.aanschafprijs.toLocaleString('nl-NL')}. De airco-prijs van € 3.000 is indicatief. Stand-by, slijtage en vervanging zitten niet in de terugverdientijd.`,
  `Airco: neemt ${Math.round(AIRCO.aandeel * 100)}% van de warmte over, SCOP ${nl(AIRCO.scop)} (fabrikanten geven vaak 5,0), max. ${nl(AIRCO.vermogenKw)} kW warmte; de rest via de radiatoren.${KOZIJNEN_UITGEVOERD > 0 ? ` Kozijnen: ${Math.round(KOZIJNEN_UITGEVOERD * 100)}% minder warmtevraag is een schatting.` : ''}`,
];

interface ZonInfo {
  panelen: number;
  wp: number;
  orientation: string;
  angle: number;
}

export function Sources({ zon }: { zon?: ZonInfo }) {
  return (
    <Card title="Bronnen en aannames" subtitle="Controleer tarieven altijd bij je eigen contract." className="span-2">
      <details className="sources-fold">
        <summary>Bronnen ({SOURCES.length})</summary>
        <div className="sources">
          <ul>
            {SOURCES.map(([what, who, url]) => (
              <li key={what}>
                {what}: <a href={url} target="_blank" rel="noreferrer">{who}</a>
              </li>
            ))}
          </ul>
        </div>
      </details>
      <details className="sources-fold">
        <summary>Aannames ({ASSUMPTIONS.length + (zon ? 1 : 0)})</summary>
        <div className="sources">
          <ul>
            {zon && (
              <li>
                {zon.panelen} panelen van {zon.wp} Wp, {zon.orientation === 'oost-west' ? 'oost-west' : 'zuid'} onder {zon.angle}°: zo staat het in je instellingen. Het is een aanname
                tot je de omvormeropbrengst invult; het model stemt de opwek daarna opnieuw af op je nota.
              </li>
            )}
            {ASSUMPTIONS.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      </details>
    </Card>
  );
}
