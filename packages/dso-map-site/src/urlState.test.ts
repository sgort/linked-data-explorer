import { expect, it } from 'vitest';

import { readUrl, writeUrl } from './urlState';

it('starts with the first activity, conclusie and decision naming on the map', () => {
  expect(readUrl('')).toEqual({
    activity: null,
    ruleSet: 'conclusie',
    dimension: 'decisionNaming',
    gemeente: null,
    view: 'kaart',
  });
});

it('reads back what it wrote', () => {
  const state = {
    activity: 'boom kappen of houtopstand vellen',
    ruleSet: 'indieningsvereisten',
    dimension: 'labelCoverage',
    gemeente: 'gm0995',
    view: 'tabel',
  } as const;
  expect(readUrl(writeUrl(state))).toEqual(state);
  expect(readUrl(writeUrl(readUrl('')))).toEqual(readUrl(''));
});

it('falls back on anything it does not know', () => {
  expect(readUrl('?regelset=toString&dimensie=x&gemeente=../a&weergave=x')).toEqual(readUrl(''));
});
