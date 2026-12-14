import { demoReason } from '../lib/mode';
import '../styles/demo.css';

const UITLEG = {
  auto: 'Demo: er is geen eigen data gevonden (geen koppelingen in .env, geen data/*.json), dus dit is een verzonnen huishouden met nepdata.',
  forced: 'Demo: staat aan via ENERGY_DEMO=1. Verzonnen huishouden met nepdata; je eigen data wordt niet gebruikt.',
  url: 'Demo: staat aan via ?demo in de adresbalk. Verzonnen huishouden met nepdata.',
  build: 'Demo: een verzonnen huishouden met nepdata, geen echte meter, nota of prijs.',
} as const;

/** Klein label naast de naam in de zijbalk; de uitleg staat in de tooltip. */
export function DemoBadge() {
  const reason = demoReason() ?? 'build';
  return (
    <span className="demo-badge" title={UITLEG[reason]}>
      demo
    </span>
  );
}
