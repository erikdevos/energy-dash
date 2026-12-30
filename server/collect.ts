/*
 * Losse collector: leest de Sparky uit en slaat kwartierwaarden op in data/p1/, zonder dashboard.
 * Haalt ook elke 6 uur het verbruik per radiator op bij Adax (data/adax/), als ADAX_CLIENT_ID is ingevuld.
 * Meet ook elke minuut de AEG-wasdroger (data/electrolux/), als AEG_API_KEY en een token zijn ingevuld.
 * Leest ook de Indevolt-thuisbatterij uit (data/indevolt/), als INDEVOLT_HOST is ingevuld.
 * Bedoeld om altijd op de achtergrond te draaien (bijv. via launchd of op een Raspberry Pi).
 * Verzamelt het dashboard al, dan wacht deze collector en neemt hij het over zodra dat stopt.
 * Start: npm run collect
 */
import { chargee } from './chargee.ts';
import { adax } from './adax.ts';
import { dryer } from './electrolux.ts';
import { battery } from './indevolt.ts';

adax.start();
dryer.start();
battery.start();

await chargee.startCollector();
console.log(
  chargee.collecting
    ? `Collector actief (${chargee.describe()}). Stoppen met Ctrl+C.`
    : 'Er verzamelt al een ander proces (waarschijnlijk het dashboard). Deze collector neemt het over zodra dat stopt.',
);
