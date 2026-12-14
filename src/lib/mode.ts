/*
 * Demo of eigen data? De demo is actief als:
 *  - dit een demo-build is (`npm run build:demo`, de versie op GitHub Pages), of
 *  - de URL ?demo bevat, of
 *  - de server meldt dat er geen eigen data is (geen .env-koppelingen, geen data/*.json), of ENERGY_DEMO=1 staat, of
 *  - er helemaal geen server bereikbaar is.
 * main.tsx bepaalt dit één keer vóór de app laadt, zodat alle modules er synchroon naar kunnen kijken.
 */

export type DemoReason = 'build' | 'url' | 'auto' | 'forced';

declare global {
  var __ENERGY_DEMO__: DemoReason | undefined;
}

/** Waarom de demo actief is, of null als je eigen data wordt getoond. */
export const demoReason = (): DemoReason | null => globalThis.__ENERGY_DEMO__ ?? null;
export const isDemo = (): boolean => demoReason() !== null;

export async function detectMode(): Promise<DemoReason | null> {
  if (typeof __DEMO__ !== 'undefined' && __DEMO__) return 'build';
  if (new URLSearchParams(window.location.search).has('demo')) return 'url';
  try {
    const res = await fetch('/api/mode', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return 'auto';
    const j = (await res.json()) as { demo?: boolean; reason?: string };
    return j.demo ? (j.reason === 'forced' ? 'forced' : 'auto') : null;
  } catch {
    return 'auto';
  }
}

export function setMode(reason: DemoReason | null): void {
  globalThis.__ENERGY_DEMO__ = reason ?? undefined;
}
