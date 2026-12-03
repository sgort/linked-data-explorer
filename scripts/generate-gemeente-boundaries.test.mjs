/**
 * Run: node scripts/generate-gemeente-boundaries.test.mjs  (part of npm run test:scripts)
 */
import assert from 'node:assert/strict';

import { toBoundaries } from './generate-gemeente-boundaries.mjs';

const ring = [
  [5.123456, 52.123456],
  [5.123457, 52.123457], // same point once rounded
  [5.2, 52.1],
  [5.2, 52.2],
  [5.123456, 52.123456],
];
const feature = (statcode, geometry = { type: 'Polygon', coordinates: [ring] }) => ({
  type: 'Feature',
  id: 'x',
  properties: { statcode, statnaam: `Naam ${statcode}`, jaarcode: 2026, rubriek: 'gemeente' },
  geometry,
});
const page = (features, links = []) => ({ type: 'FeatureCollection', features, links });

const checks = {
  'keeps statcode and statnaam only, sorted by code': () => {
    const out = toBoundaries(page([feature('GM0995'), feature('GM0361')]), ['gm0361', 'gm0995']);
    assert.deepEqual(
      out.features.map((f) => f.properties),
      [
        { statcode: 'GM0361', statnaam: 'Naam GM0361' },
        { statcode: 'GM0995', statnaam: 'Naam GM0995' },
      ]
    );
    assert.deepEqual(Object.keys(out.features[0]), ['type', 'properties', 'geometry']);
  },
  'rounds coordinates, drops repeated points and keeps rings closed': () => {
    const [f] = toBoundaries(page([feature('GM0995')]), ['gm0995']).features;
    assert.deepEqual(f.geometry.coordinates, [
      [
        [5.1235, 52.1235],
        [5.2, 52.1],
        [5.2, 52.2],
        [5.1235, 52.1235],
      ],
    ]);
  },
  'drops a ring that rounding flattens, but never a whole gemeente': () => {
    const speck = [
      [5, 52],
      [5.00001, 52],
      [5.00001, 52.00001],
      [5, 52],
    ];
    const multi = { type: 'MultiPolygon', coordinates: [[ring, speck], [speck]] };
    const [f] = toBoundaries(page([feature('GM0995', multi)]), ['gm0995']).features;
    assert.equal(f.geometry.coordinates.length, 1);
    assert.equal(f.geometry.coordinates[0].length, 1);
    const gone = { type: 'Polygon', coordinates: [speck] };
    assert.throws(() => toBoundaries(page([feature('GM0995', gone)]), ['gm0995']), /GM0995/);
  },
  'fails on a gemeente either side does not have': () => {
    assert.throws(
      () => toBoundaries(page([feature('GM0995')]), ['gm0995', 'gm0361']),
      /no boundary for: gm0361/
    );
    assert.throws(
      () => toBoundaries(page([feature('GM0995'), feature('GM0001')]), ['gm0995']),
      /not in the authority list: gm0001/
    );
  },
  'fails on a duplicate, and on an answer with more pages': () => {
    assert.throws(
      () => toBoundaries(page([feature('GM0995'), feature('GM0995')]), ['gm0995']),
      /twice: gm0995/
    );
    assert.throws(
      () => toBoundaries(page([feature('GM0995')], [{ rel: 'next' }]), ['gm0995']),
      /more than one page/
    );
  },
};

for (const [name, check] of Object.entries(checks)) {
  check();
  console.log(`  ok  ${name}`);
}
console.log(`PASS: ${Object.keys(checks).length} checks`);
