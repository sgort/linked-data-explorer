import { expect, test } from 'vitest';

import { parseDsoDeepLink } from './dsoDeepLink';

const URN = 'nl.imow-gm0995.activiteit.HoutopstandVellen';

test('reads the link dso.open-regels.nl makes', () => {
  expect(
    parseDsoDeepLink(`?view=dso&tab=quality&env=prod&datum=02-12-2026&urn=${URN}`)
  ).toMatchObject({
    tab: 'quality',
    env: 'prod',
    datum: '02-12-2026',
    urn: URN,
    authority: { level: 'gemeente', code: 'gm0995' },
  });
});

test.each(['', '?', '?view=bpmn', `?tab=quality&urn=${URN}`])('%s is no such link', (search) => {
  expect(parseDsoDeepLink(search)).toBeNull();
});

test('finds the authority of another level by its code', () => {
  const link = parseDsoDeepLink('?view=dso&urn=nl.imow-pv24.activiteit.Ontgronden');
  expect(link?.authority).toMatchObject({ level: 'provincie', code: 'pv24' });
});

test('keeps the activity of an authority that is not in the register', () => {
  const urn = 'nl.imow-gm9999.activiteit.Kappen';
  expect(parseDsoDeepLink(`?view=dso&urn=${urn}`)).toEqual({ urn });
});

test('leaves out what is missing or not valid', () => {
  expect(parseDsoDeepLink('?view=dso')).toEqual({});
  expect(
    parseDsoDeepLink('?view=dso&tab=admin&env=test&datum=2026-12-02&urn=../../v1/health')
  ).toEqual({});
});

test.each(['31-02-2026', '00-12-2026', '02-13-2026', '2-12-2026'])('%s is not a date', (datum) => {
  expect(parseDsoDeepLink(`?view=dso&datum=${datum}`)).toEqual({});
});
