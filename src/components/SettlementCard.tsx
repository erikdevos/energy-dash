import type { Settlement } from '../model/settlement';
import { Card } from './Card';
import { fmt } from './charts/scale';
import { Rich } from './Rich';

const datum = (iso: string) => new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
const imp = (f: { impN: number; impD: number }) => f.impN + f.impD;
const exp = (f: { expN: number; expD: number }) => f.expN + f.expD;

/** Verwachte eindafrekening van het afgelopen contract, met saldering tot de einddatum. */
export function SettlementCard({ s, leverancier }: { s: Settlement; leverancier: string }) {
  const laatsteDag = new Date(new Date(s.tot).getTime() - 86_400_000).toISOString();
  const netto = exp(s.totaal) - imp(s.totaal);
  const rows: Array<[string, number]> = [
    ['Stroom na saldering', s.stroom],
    ['Energiebelasting', s.energiebelasting],
    ['Terugleververgoeding', -s.vergoeding],
    ...(s.terugleverkosten > 0 ? ([['Terugleverkosten', s.terugleverkosten]] as Array<[string, number]>) : []),
    [`Vaste leveringskosten (${s.maanden} mnd)`, s.vast],
    ['Netbeheerkosten', s.netbeheer],
    ['Vermindering energiebelasting', -s.vermindering],
  ];
  const m = s.eindstand?.meter;
  const ca = s.eindstand?.geschat ? 'ca. ' : '';
  const stand = (v: number) => `${ca}${fmt.int(v)}`;
  const nogNietGezien = s.maanden - s.maandenGefactureerd;
  return (
    <Card
      className="span-2"
      title={`Eindafrekening ${leverancier}`}
      subtitle={`${datum(s.van)} t/m ${datum(laatsteDag)} · ${m ? 'op basis van je meterstanden' : 'verwachting van het model, want de meterstand op de einddatum ontbreekt'}`}
    >
      <p className={`settle-result big ${s.saldo <= 0 ? 'good' : 'bad'}`}>
        {s.saldo <= 0 ? `Je krijgt ongeveer ${fmt.eur(-s.saldo)} terug` : `Je betaalt ongeveer ${fmt.eur(s.saldo)} bij`}
      </p>
      <p className="settle-sub">
        {netto >= 0
          ? `Je leverde in deze periode ${fmt.int(netto)} kWh meer terug dan je afnam, en dat telt nog mee met saldering.`
          : `Je nam in deze periode ${fmt.int(-netto)} kWh meer af dan je terugleverde.`}
      </p>
      {m && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Meterstand op {datum(s.tot)}</th>
                <th>Normaal</th>
                <th>Dal</th>
                <th>Sinds de vorige nota</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Afname</td>
                <td>{stand(m.importT2)}</td>
                <td>{stand(m.importT1)}</td>
                <td>{fmt.kwh(imp(s.totaal))}</td>
              </tr>
              <tr>
                <td>Teruglevering</td>
                <td>{stand(m.exportT2)}</td>
                <td>{stand(m.exportT1)}</td>
                <td>{fmt.kwh(exp(s.totaal))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <details className="details">
        <summary>Hoe komt dit bedrag tot stand?</summary>
        <div className="breakdown settle-lines">
          {rows
            .filter(([, v]) => Math.abs(v) >= 0.5)
            .map(([label, v]) => (
              <div key={label} className="settle-line">
                <span>{label}</span>
                <span>{fmt.eur2Terug(v)}</span>
              </div>
            ))}
          <div className="settle-line total">
            <span>Kosten periode</span>
            <span>{fmt.eur2Terug(s.kosten)}</span>
          </div>
          <div className="settle-line">
            <span>Betaalde termijnen ({s.maanden} maanden)</span>
            <span>{fmt.eur2Terug(-s.termijnen)}</span>
          </div>
          <div className="settle-line total">
            <span>Verwachte eindafrekening</span>
            <span>{fmt.eur2Terug(s.saldo)}</span>
          </div>
        </div>
      </details>
      <Rich as="p" className="hint">
        {s.eindstand?.geschat ? 'Rond middernacht is geen stand afgelezen; hij is teruggerekend uit de eerstvolgende meting en de uurcijfers van de tweede meter. ' : ''}
        {nogNietGezien > 0 ? `Van ${nogNietGezien} ${nogNietGezien === 1 ? 'maand' : 'maanden'} is geen termijnnota ingelezen; daar telt je termijnbedrag. ` : ''}
        Gerekend met de tarieven van je laatste jaarnota. Vergelijk de standen met die op de eindnota; zodra die nota is ingelezen, verdwijnt deze kaart.
      </Rich>
    </Card>
  );
}
