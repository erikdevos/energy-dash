// Draait na `npm install`: maakt src/model/profile.local.ts aan als hij ontbreekt (hij staat in .gitignore).
import { copyFileSync, existsSync } from 'node:fs';

const local = new URL('../src/model/profile.local.ts', import.meta.url);
if (!existsSync(local)) {
  copyFileSync(new URL('../src/model/profile.example.ts', import.meta.url), local);
  console.log('src/model/profile.local.ts aangemaakt uit profile.example.ts: pas hem aan met je eigen contract.');
}
