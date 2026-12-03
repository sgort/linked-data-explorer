#!/usr/bin/env node
/**
 * generate-gemeente-boundaries.mjs: the gemeente boundaries dso.open-regels.nl draws.
 *
 * Run once a year, after the municipal mergers of 1 January, and commit the
 * result through a pull request:
 *
 *   npm run boundaries:generate -- 2027
 *
 * Source: CBS Gebiedsindelingen on PDOK (CC BY 4.0), collection
 * gemeente_gegeneraliseerd, which is already simplified for maps. Every gemeente
 * must be in dsoAuthorities.json and the reverse; a mismatch stops the script and
 * usually means a merger, so run `npm run authorities:generate` first.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ITEMS =
  'https://api.pdok.nl/cbs/gebiedsindelingen/ogc/v1/collections/gemeente_gegeneraliseerd/items';
const AUTHORITIES = new URL('../packages/frontend/src/data/dsoAuthorities.json', import.meta.url);
const OUTPUT_DIR = new URL('../packages/dso-map-site/public/data/', import.meta.url);

/** Four decimals is about ten metres. Neighbours round alike, so borders still meet. */
const round = (n) => Math.round(n * 1e4) / 1e4;

function roundRing(ring) {
  const points = ring
    .map(([x, y]) => [round(x), round(y)])
    .filter(([x, y], i, all) => i === 0 || x !== all[i - 1][0] || y !== all[i - 1][1]);
  // A closed ring needs four points; fewer is a speck that rounding flattened.
  return points.length >= 4 ? points : null;
}

/** Null when the outer ring is gone: its holes mean nothing without it. */
function roundPolygon([outer, ...holes]) {
  const rounded = roundRing(outer);
  return rounded && [rounded, ...holes.map(roundRing).filter(Boolean)];
}

function roundGeometry({ type, coordinates }) {
  if (type === 'Polygon') return { type, coordinates: roundPolygon(coordinates) };
  if (type !== 'MultiPolygon') throw new Error(`Unexpected geometry: ${type}`);
  const polygons = coordinates.map(roundPolygon).filter(Boolean);
  return { type, coordinates: polygons.length > 0 ? polygons : null };
}

/** @param codes the gemeente codes the map knows, lower case (gm0995) */
export function toBoundaries(page, codes) {
  if (page.links?.some((l) => l.rel === 'next')) {
    throw new Error('PDOK answered with more than one page; raise the limit');
  }
  const found = page.features.map((f) => f.properties.statcode.toLowerCase());
  const problems = [
    ['twice', found.filter((c, i) => found.indexOf(c) !== i)],
    ['not in the authority list', found.filter((c) => !codes.includes(c))],
    ['no boundary for', codes.filter((c) => !found.includes(c))],
  ].filter(([, list]) => list.length > 0);
  if (problems.length > 0) {
    throw new Error(problems.map(([what, list]) => `${what}: ${list.join(', ')}`).join('\n'));
  }

  const features = page.features.map(({ properties: { statcode, statnaam }, geometry }) => {
    const rounded = roundGeometry(geometry);
    if (!rounded.coordinates) throw new Error(`Nothing left of ${statcode} after rounding`);
    return { type: 'Feature', properties: { statcode, statnaam }, geometry: rounded };
  });
  features.sort((a, b) => a.properties.statcode.localeCompare(b.properties.statcode));
  return { type: 'FeatureCollection', features };
}

async function main() {
  const year = process.argv[2] ?? '';
  if (!/^20\d\d$/.test(year)) throw new Error('Give the year, e.g. 2027');
  const res = await fetch(`${ITEMS}?f=json&limit=1000&jaarcode=${year}`);
  if (!res.ok) throw new Error(`PDOK answered HTTP ${res.status}`);
  const codes = JSON.parse(readFileSync(AUTHORITIES, 'utf8'))
    .authorities.filter((a) => a.level === 'gemeente')
    .map((a) => a.code);
  const boundaries = toBoundaries(await res.json(), codes);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = fileURLToPath(new URL(`gemeenten-${year}.geojson`, OUTPUT_DIR));
  // One gemeente per line, so next year's diff shows which ones changed.
  const lines = boundaries.features.map((f) => JSON.stringify(f)).join(',\n');
  writeFileSync(file, `{"type":"FeatureCollection","features":[\n${lines}\n]}\n`);
  console.log(`Wrote ${boundaries.features.length} gemeenten to ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
