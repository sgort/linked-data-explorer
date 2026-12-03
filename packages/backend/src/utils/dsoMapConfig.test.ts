import fs from 'fs';
import path from 'path';

import {
  activityKey,
  DSO_MAP_ACTIVITIES,
  DSO_MAP_AUTHORITIES,
  parseActivities,
  parseAuthorities,
} from './dsoMapConfig';

describe('activityKey', () => {
  test.each([
    ['Boom kappen of houtopstand vellen', 'boom kappen of houtopstand vellen'],
    ['  Boom   kappen\n of\thoutopstand vellen ', 'boom kappen of houtopstand vellen'],
    ['BOOM KAPPEN', 'boom kappen'],
    ['Café́ reünie', 'cafe reunie'],
    ['Boom kappen', 'boom kappen'],
  ])('normalises %j', (name, key) => {
    expect(activityKey(name)).toBe(key);
  });

  test('keeps different names apart', () => {
    expect(activityKey('Boom kappen')).not.toBe(activityKey('Boom kappen (kopie)'));
  });
});

describe('parseActivities', () => {
  test('adds the key to each entry', () => {
    expect(
      parseActivities({ activities: [{ name: ' Boom  Kappen ', level: 'gemeente' }] })
    ).toEqual([{ key: 'boom kappen', name: 'Boom  Kappen', level: 'gemeente' }]);
  });

  test.each([
    ['not an object', null],
    ['no list', {}],
    ['an empty list', { activities: [] }],
    ['an entry that is not an object', { activities: ['x'] }],
    ['an empty name', { activities: [{ name: ' ', level: 'gemeente' }] }],
    ['a level without boundaries yet', { activities: [{ name: 'x', level: 'provincie' }] }],
    [
      'two names that normalise to one key',
      {
        activities: [
          { name: 'Boom kappen', level: 'gemeente' },
          { name: 'boom  KAPPEN', level: 'gemeente' },
        ],
      },
    ],
  ])('refuses %s', (_label, raw) => {
    expect(() => parseActivities(raw)).toThrow(/dso-map-activities/);
  });
});

describe('parseAuthorities', () => {
  const entry = { level: 'gemeente', name: 'Gemeente Lelystad', code: 'gm0995', oin: '1' };

  test('keeps the gemeenten, without the "Gemeente" prefix', () => {
    expect(
      parseAuthorities({ authorities: [entry, { ...entry, level: 'provincie', code: 'pv24' }] })
    ).toEqual([{ level: 'gemeente', name: 'Lelystad', code: 'gm0995', oin: '1' }]);
  });

  test.each([
    ['not an object', null],
    ['no list', {}],
    ['an entry without an OIN', { authorities: [{ ...entry, oin: '' }] }],
    ['an entry without a code', { authorities: [{ ...entry, code: undefined }] }],
  ])('refuses %s', (_label, raw) => {
    expect(() => parseAuthorities(raw)).toThrow(/dso-authorities/);
  });
});

describe('the committed files', () => {
  test('configure the first activity', () => {
    expect(DSO_MAP_ACTIVITIES).toEqual([
      {
        key: 'boom kappen of houtopstand vellen',
        name: 'Boom kappen of houtopstand vellen',
        level: 'gemeente',
      },
    ]);
  });

  test('list all 342 gemeenten', () => {
    expect(DSO_MAP_AUTHORITIES).toHaveLength(342);
  });

  // The frontend's file is not in the backend's deploy artifact, so the
  // backend carries its own copy. generate-dso-authorities.mjs writes both.
  test('the authority list is byte-identical to the frontend copy', () => {
    const backend = path.resolve(__dirname, '../../config/dso-authorities.json');
    const frontend = path.resolve(__dirname, '../../../frontend/src/data/dsoAuthorities.json');
    expect(fs.readFileSync(backend).equals(fs.readFileSync(frontend))).toBe(true);
  });
});
