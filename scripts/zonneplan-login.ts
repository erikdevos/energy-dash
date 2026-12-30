/*
 * Koppelt je Zonneplan-account, zodat het dashboard de metingen van de Zonneplan Connect (P1-meter) kan teruglezen.
 * Draai dit zelf in een terminal: npm run zonneplan:login (je adres mag erachter: npm run zonneplan:login -- jij@example.com)
 *
 * Zonneplan mailt je een code. Je e-mailadres wordt alleen naar Zonneplan gestuurd en niet bewaard; de toegangssleutel komt in
 * data/zonneplan/koppeling.json (alleen voor jou leesbaar, niet in git). Ontkoppelen: verwijder dat bestand.
 */
import { createInterface } from 'node:readline/promises';
import { requestCode, submitCode, zonneplan } from '../server/zonneplan.ts';

const rl = createInterface({ input: process.stdin, output: process.stdout });
try {
  const email = (process.argv[2] ?? (await rl.question('E-mailadres van je Zonneplan-account: '))).trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Dat lijkt geen e-mailadres.');
  const { session, verifier } = await requestCode(email);
  const code = (await rl.question('Zonneplan heeft je een code gemaild. Vul die hier in: ')).replace(/\s/g, '');
  const { since } = await submitCode(session, verifier, code);
  console.log(`Gekoppeld.${since ? ` De Connect meet sinds ${new Date(since).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' })}.` : ' De Connect heeft nog niets gemeten.'}`);
  await zonneplan.syncNow();
  const { days, error } = await zonneplan.read();
  console.log(error ?? `Uurcijfers opgehaald voor ${days.length} ${days.length === 1 ? 'dag' : 'dagen'}. Bekijk de vergelijking op de pagina Gegevens.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  rl.close();
}
