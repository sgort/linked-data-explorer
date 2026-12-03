import { describe, expect, it } from 'vitest';

import {
  cellOf,
  cellText,
  type Choice,
  countStates,
  listGemeenten,
  percent,
  rampColor,
  search,
  tableRows,
} from './model';
import { BOUNDARIES, LELYSTAD_CELLS, MAP } from './testData';

const gemeenten = listGemeenten(BOUNDARIES, MAP);
const choice: Choice = { ruleSet: 'conclusie', dimension: 'decisionNaming' };
const names = (list: { name: string }[]) => list.map((g) => g.name);

describe('listGemeenten', () => {
  it('joins boundaries and results, and keeps a merged gemeente that has no boundary', () => {
    expect(names(gemeenten)).toEqual([
      'Alkmaar',
      'Almere',
      'Groningen',
      'Lelystad',
      'Opgeheven',
      'Steenwijkerland',
      'Súdwest-Fryslân',
    ]);
    expect(gemeenten.find((g) => g.name === 'Steenwijkerland')?.row).toBeNull();
  });
});

describe('cellOf', () => {
  it('reads one dimension of one rule set', () => {
    expect(cellOf(LELYSTAD_CELLS, choice)).toMatchObject({ num: 3, den: 7 });
    expect(cellOf(LELYSTAD_CELLS, { ...choice, ruleSet: 'indieningsvereisten' })).toMatchObject({
      num: 1,
      den: 21,
    });
  });

  it('ignores the rule set for legal traceability', () => {
    const legal = { dimension: 'legalTraceability' } as const;
    expect(cellOf(LELYSTAD_CELLS, { ...legal, ruleSet: 'conclusie' })).toBe(
      cellOf(LELYSTAD_CELLS, { ...legal, ruleSet: 'indieningsvereisten' })
    );
  });

  it('has a state of its own for a gemeente no run covered, never a zero', () => {
    expect(cellOf(null, choice)).toEqual({ state: 'unknown' });
  });
});

it('counts every gemeente once', () => {
  expect(countStates(gemeenten, choice)).toEqual({
    scored: 3,
    not_published: 1,
    ambiguous: 1,
    failed: 1,
    incomplete: 0,
    absent: 0,
    none: 0,
    unknown: 1,
  });
});

describe('texts', () => {
  it('gives the fraction, the percentage and the stale date', () => {
    expect(cellText({ state: 'scored', num: 3, den: 7, value: 0.4286 }, 'decisionNaming')).toBe(
      '3/7 semantisch (43%)'
    );
    expect(cellText({ state: 'ambiguous', staleSince: '2026-12-01' }, 'decisionNaming')).toBe(
      'Meerdere activiteiten, verouderd sinds 01-12-2026'
    );
  });

  it('rounds to 0% and 100% only when that is exact', () => {
    expect([0, 0.003, 0.5, 0.997, 1].map(percent)).toEqual(['0%', '1%', '50%', '99%', '100%']);
  });
});

it('runs the ramp from its first to its last colour', () => {
  expect(rampColor(0)).toBe('rgb(254, 240, 138)');
  expect(rampColor(0.5)).toBe('rgb(56, 169, 196)');
  expect(rampColor(0.125)).toBe('rgb(194, 226, 153)');
  expect(rampColor(1)).toBe('rgb(23, 37, 84)');
});

describe('tableRows', () => {
  const rows = (options: Partial<Parameters<typeof tableRows>[2]>) =>
    names(
      tableRows(gemeenten, choice, {
        filter: 'all',
        sort: 'name',
        descending: false,
        ...options,
      }).map((r) => r.gemeente)
    );

  it('sorts on name both ways and leaves the list itself alone', () => {
    expect(rows({ descending: true })[0]).toBe('Súdwest-Fryslân');
    expect(rows({})[0]).toBe('Alkmaar');
  });

  it('keeps gemeenten without a value last, whichever way values are sorted', () => {
    expect(rows({ sort: 'value' }).slice(0, 4)).toEqual([
      'Lelystad',
      'Opgeheven',
      'Alkmaar',
      'Almere',
    ]);
    expect(rows({ sort: 'value', descending: true }).slice(0, 4)).toEqual([
      'Alkmaar',
      'Opgeheven',
      'Lelystad',
      'Almere',
    ]);
  });

  it('sorts on status in the order of the legend, and filters', () => {
    expect(rows({ sort: 'state' }).slice(2, 5)).toEqual([
      'Opgeheven',
      'Súdwest-Fryslân',
      'Groningen',
    ]);
    expect(rows({ sort: 'state', descending: true })[0]).toBe('Steenwijkerland');
    expect(rows({ filter: 'failed' })).toEqual(['Almere']);
  });
});

describe('search', () => {
  it('ignores case and accents, and finds a code', () => {
    expect(names(search(gemeenten, ' sudwest'))).toEqual(['Súdwest-Fryslân']);
    expect(names(search(gemeenten, 'GM0995'))).toEqual(['Lelystad']);
  });

  it('puts names that start with the query first', () => {
    expect(names(search(gemeenten, 'al'))).toEqual(['Alkmaar', 'Almere']);
    expect(names(search(gemeenten, 'st'))).toEqual([
      'Steenwijkerland',
      'Lelystad',
      'Súdwest-Fryslân',
    ]);
  });

  it('waits for two characters', () => {
    expect(search(gemeenten, 'a ')).toEqual([]);
  });
});
