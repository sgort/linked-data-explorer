import './index.css';

import { createApi, ldeFor } from './api';
import { startApp } from './app';
import { createMap, swatch } from './map';
import type { Boundaries } from './model';

/** The file scripts/generate-gemeente-boundaries.mjs wrote for this year. */
const BOUNDARY_YEAR = 2026;

async function loadBoundaries(): Promise<Boundaries> {
  const res = await fetch(`/data/gemeenten-${BOUNDARY_YEAR}.geojson`);
  if (!res.ok) throw new Error(`Boundaries: HTTP ${res.status}`);
  return (await res.json()) as Boundaries;
}

void startApp(document.getElementById('app') as HTMLElement, {
  api: createApi(location.hostname),
  lde: ldeFor(location.hostname),
  boundaryYear: BOUNDARY_YEAR,
  loadBoundaries,
  createMap,
  swatch,
});
