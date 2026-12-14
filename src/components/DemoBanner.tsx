import { demoReason } from '../lib/mode';
import '../styles/demo.css';

/** Balk bovenaan in de demo: laat niemand denken dat dit echte meetgegevens zijn, en zegt waarom je de demo ziet. */
export function DemoBanner() {
  const reason = demoReason();
  return (
    <div className="demo-banner" role="note">
      <strong>Demo-modus</strong>
      <span>
        {reason === 'auto' ? (
          <>
            Er is geen eigen data gevonden (geen koppelingen in <code>.env</code>, geen <code>data/*.json</code>), dus je ziet een verzonnen huishouden met nepdata.
            Zet je eigen gegevens neer en herlaad om je echte dashboard te zien.
          </>
        ) : reason === 'forced' ? (
          <>Demo staat aan via ENERGY_DEMO=1: een verzonnen huishouden met nepdata. Je eigen data wordt niet gebruikt of getoond.</>
        ) : reason === 'url' ? (
          <>
            Demo staat aan via <code>?demo</code> in de adresbalk: een verzonnen huishouden met nepdata. Haal <code>?demo</code> weg voor je eigen data.
          </>
        ) : (
          <>Een verzonnen huishouden met nepdata: geen echte meter, nota of prijs. Schuif gerust aan de knoppen, er gaat niets verloren of de deur uit.</>
        )}
      </span>
      <a href="https://github.com/erikdevos/energy-dash" target="_blank" rel="noreferrer">
        Broncode
      </a>
    </div>
  );
}
