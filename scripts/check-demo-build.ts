// Controleert na `npm run build:demo` dat de demo-bundel geen eigen gegevens bevat.
// De waarden uit je eigen profiel worden uit src/model/profile.local.ts gelezen, dus ze staan nergens dubbel.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO } from '../src/model/profile.demo.ts';
import { LOCAL } from '../src/model/profile.local.ts';

const DIST = 'dist-demo';
if (!existsSync(join(DIST, 'index.html'))) {
  console.error('dist-demo/index.html ontbreekt: draai eerst `npm run build:demo`.');
  process.exit(1);
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const files = walk(DIST);
const text = files.filter((f) => /\.(js|css|html|json|svg|map)$/.test(f)).map((f) => ({ f, s: readFileSync(f, 'utf8') }));

const problems: string[] = [];

// 1. De echte API-laag praat met de server; in de demo mag die er niet in zitten.
for (const { f, s } of text) if (/\/api\/(live|prices|jaarnotas|maanden)/.test(s)) problems.push(`${f}: bevat een verwijzing naar de echte API`);

// 2. Waarden uit je eigen profiel (contractkeuze, aanbod) mogen niet in de bundel staan. Waarden die het demoprofiel zelf ook
//    heeft (bijvoorbeeld in een verse clone, waar profile.local.ts nog het voorbeeld is) zijn juist bedoeld en tellen niet mee.
const demoValues = new Set([DEMO.keuze.voorschotPerMaand, DEMO.keuze.jaarkostenAanbod].map((n) => String(n)));
const secrets = [LOCAL.keuze.voorschotPerMaand, LOCAL.keuze.jaarkostenAanbod].map((n) => String(n)).filter((v) => !demoValues.has(v));
for (const { f, s } of text) {
  for (const v of secrets) {
    const re = new RegExp(`(?<![\\d.])${v.replace('.', '\\.')}(?![\\d])`);
    if (re.test(s)) problems.push(`${f}: bevat de waarde ${v} uit profile.local.ts`);
  }
}

// 3. Geen losse databestanden uit data/ (alleen wat bewust is ingebouwd).
for (const f of files) if (/(^|[\\/])(jaarnotas|maanden|meterstanden|dagen|p1)[^\\/]*\.json$/.test(f)) problems.push(`${f}: lijkt een databestand`);

if (problems.length) {
  console.error('Demo-build niet veilig om te publiceren:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log(`Demo-build ok: ${files.length} bestanden gecontroleerd, geen echte API en geen waarden uit je eigen profiel.`);
