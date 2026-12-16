import type { Aanbieding } from '../lib/api';
import type { SupplierRow } from '../model/suppliers';
import type { YearData } from '../model/types';
import { Card } from './Card';
import { fmt } from './charts/scale';
import { Rich } from './Rich';

interface Props {
  offer: Aanbieding;
  /** ranglijst voor jouw huishouden (zoals nu of met plannen) */
  rows: SupplierRow[];
  year: YearData;
}

/** Een persoonlijk aanbod naast het model: dezelfde regels, en hoe gevoelig het is voor het prijsniveau. */
export function OfferCard({ offer, rows }: Props) {
  const mine = rows.find((r) => r.contract.id === offer.contractId);
  const line = (k: string) => mine?.outcome.costs.find((l) => l.key === k)?.eur ?? 0;
  const imp = mine?.outcome.totals.imp ?? 0;
  const exp = mine?.outcome.totals.exp ?? 0;
  if (!mine) return null;

  // verschil op de afgeronde bedragen, zodat het klopt met wat ernaast staat
  const gap = Math.round(mine.total) - Math.round(offer.jaarkosten);
  const verdict = gap === 0 ? 'gelijk aan het aanbod' : `${fmt.eur(Math.abs(gap))} ${gap < 0 ? 'lager' : 'hoger'} dan het aanbod`;
  const r = offer.regels;
  // gemiddelde prijzen per kWh in het aanbod, zonder energiebelasting
  const offerBuy = (r.verbruik + r.inkoopvergoeding) / offer.afnameKwh;
  const offerSell = -(r.terugleververgoeding + r.zonnebonus) / offer.terugKwh;
  const modelBuy = imp ? line('levering') / imp : 0;
  const modelSell = exp ? -line('terug') / exp : 0;
  const rowsTable: Array<[string, string, string]> = [
    ['Afname', `${fmt.int(offer.afnameKwh)} kWh`, `${fmt.int(imp)} kWh`],
    ['Teruglevering', `${fmt.int(offer.terugKwh)} kWh`, `${fmt.int(exp)} kWh`],
    ['Afnameprijs per kWh, zonder belasting', fmt.perKwh(offerBuy), fmt.perKwh(modelBuy)],
    ['Terugleverprijs per kWh, met bonus', fmt.perKwh(offerSell), fmt.perKwh(modelSell)],
    ['Energiebelasting', fmt.eur(r.energiebelasting), fmt.eur(line('eb'))],
    ['Vaste leveringskosten', fmt.eur(r.vasteKosten), fmt.eur(line('vast'))],
    ['Netbeheer en vermindering', fmt.eurTerug(r.netbeheer + r.verminderingEB), fmt.eurTerug(line('net') + line('verm'))],
  ];

  return (
    <Card
      title={`Jouw aanbod van ${offer.leverancier}`}
      subtitle={`Opgeslagen op ${new Date(offer.datum).toLocaleDateString('nl-NL')}. Het aanbod rekent met het verbruik dat je opgaf (${fmt.int(offer.afnameKwh)} kWh afname); het model met je realistische jaargegevens.`}
      className="span-2"
    >
      <div className="lev-offer">
        <div className="lev-offer-num">
          <span>Aanbod</span>
          <strong>{fmt.eur(offer.jaarkosten)}</strong>
          <small>per jaar, {fmt.eur(offer.perMaand)} per maand{offer.perMaandSlim ? `, ${fmt.eur(offer.perMaandSlim)} met slim verbruik` : ''}</small>
        </div>
        <div className="lev-offer-num">
          <span>Model (realistisch)</span>
          <strong>{fmt.eurTerug(mine.total)}</strong>
          <small>per jaar, {verdict}</small>
        </div>
      </div>
      <details className="lev-notes">
        <summary>Waar zit het verschil?</summary>
        <div className="table-wrap">
          <table className="data-table lev-diff">
            <thead>
              <tr>
                <th>Onderdeel</th>
                <th>Aanbod</th>
                <th>Model</th>
              </tr>
            </thead>
            <tbody>
              {rowsTable.map(([label, o, m]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{o}</td>
                  <td>{m}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Rich as="p" className="hint">
          Voorwaarden: {offer.voorwaarden.join('; ')}. {offer.opmerking ?? ''}
        </Rich>
      </details>
    </Card>
  );
}
